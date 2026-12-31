// scripts/update.sh --resume and --arm-resume: the states of a box that no
// single cut of today's updater gives (an older updater's journal, a torn
// checkout, a checkout that a person moved, a locked or disabled office), and
// the gate on the office's unit (task 16627d00). Cuts of a whole update are in
// update-sh-resume.test.ts.
import { describe, it, expect, beforeEach } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import {
  buildFixture,
  fx,
  head,
  journalPath,
  OLD_BUN,
  porcelain,
  readJournal,
  readRecord,
  serviceOps,
  sh,
  signalStub,
  status,
  stubCalls,
  UPDATE_SH,
  useUpdateFixture,
} from "./update-sh-fixture.ts";
import {
  answers,
  armResume,
  boot,
  journalValue,
  mixedStarts,
  officeDown,
  officeStarts,
  resume,
  TAG,
  tearTracked,
  trackWorld,
  update,
  whole,
  world,
  writeJournal,
  writeRelease,
} from "./update-sh-boot.ts";
import { mayStart } from "./update-sh-units.ts";

useUpdateFixture();

const builds = () =>
  stubCalls().filter((l) => /^bun (install|run build:ui)/.test(l));

async function box(newFiles?: Record<string, string>): Promise<void> {
  await buildFixture({ newFiles });
  trackWorld();
  await sh(fx.repo, "git fetch -q --tags origin");
  const armed = await armResume();
  expect(armed.out).not.toContain("not implemented");
  expect(armed.code).toBe(0);
}

// The checkout of the new release, with the old node_modules and UI.
async function mixedDisk(): Promise<void> {
  await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
  expect(world()).toEqual({ ...whole("old"), app: "new" });
}

async function expectOldRuns(): Promise<void> {
  expect(world()).toEqual(whole("old"));
  expect(head()).toBe(fx.oldCommit);
  expect(await porcelain()).toBe("");
  expect(answers()).toBe(true);
  expect(mixedStarts()).toEqual([]);
  expect(readJournal()).toBeNull();
}

describe("the gate on the office's unit", () => {
  beforeEach(() => box());

  it("refuses a start only while the journal says the disk is a mix", () => {
    const dir = join(
      fx.env.XDG_CONFIG_HOME!,
      "systemd",
      "user",
      "isomux.service.d",
    );
    const starts: Record<string, boolean> = { "no journal": mayStart(dir) };
    // An older updater keeps its two-line journal during its own start.
    writeFileSync(journalPath(), `commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
    starts["two lines"] = mayStart(dir);
    for (const phase of [
      "deps",
      "mixed",
      "whole",
      "landed",
      "back",
      "restored",
    ]) {
      writeJournal({ phase });
      starts[phase] = mayStart(dir);
    }
    expect(starts).toEqual({
      "no journal": true,
      "two lines": true,
      deps: true,
      mixed: false,
      whole: true,
      landed: true,
      back: false,
      restored: true,
    });
  });
});

describe("an update that an older updater began", () => {
  for (const [name, moved] of [
    ["before its checkout", false],
    ["after its checkout", true],
  ] as const) {
    it(`and a cut ended ${name}: the old release runs after one boot`, async () => {
      await box();
      if (moved) await mixedDisk();
      writeFileSync(journalPath(), `commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
      expect((await boot())?.code).toBe(0);
      await expectOldRuns();
      expect(status().result).toBe("failed");
    });
  }

  // Its fetches sync no refs and no loose objects, and nothing repairs them
  // later: the packages and Caddy need the target's installer.
  it("what it fetched outlives a cut from the moment the resume can run", async () => {
    await buildFixture({});
    trackWorld();
    const origin = join(fx.base, "origin.git");
    const trust = join(fx.statusDir, "trust.git");
    const checkout = join(fx.repo, ".git");
    const ref = `refs/tags/${TAG}`;
    await sh(
      fx.base,
      `mkdir -p ${fx.statusDir} && git init -q --bare ${trust} && git -C ${trust} fetch -q --depth 1 ${origin} ${ref}:${ref}`,
    );
    await sh(
      fx.repo,
      `git fetch -q ${origin} ${ref} && git update-ref ${ref} ${fx.newCommit}`,
    );
    writeFileSync(journalPath(), `commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
    const calls = join(fx.base, "sync-calls.log");
    writeFileSync(calls, "");
    writeFileSync(
      join(fx.base, "bin", "sync"),
      `#!/usr/bin/env bash\necho "$*" >> "${calls}"\nexec ${Bun.which("sync")} "$@"\n`,
      { mode: 0o755 },
    );
    expect((await armResume()).code).toBe(0);

    // The cut: what no sync of its filesystem covered is empty.
    const flushed = readFileSync(calls, "utf8")
      .split("\n")
      .filter((l) => /^(-f|--file-system) /.test(l))
      .flatMap((l) => l.split(" ").slice(1));
    for (const git of [trust, checkout]) {
      expect(readFileSync(join(git, ref), "utf8")).toMatch(/^[0-9a-f]{40}\n$/);
      if (flushed.some((dir) => `${git}/`.startsWith(`${dir}/`))) continue;
      writeFileSync(join(git, ref), "");
      writeFileSync(join(git, "FETCH_HEAD"), "");
    }

    expect((await boot())?.code).toBe(0);
    await expectOldRuns();
    // The resume knows the release, so it can run that one's installer.
    expect(status().message).toContain(TAG);
    for (const git of [trust, checkout])
      expect(await sh(git, `git rev-parse ${ref}^{commit}`)).toBe(fx.newCommit);
    expect((await update()).code).toBe(0);
    expect(world()).toEqual(whole("new"));
    expect(status().result).toBe("ok");
  });
});

describe("what a hard cut leaves in the checkout", () => {
  beforeEach(() => box());

  it("a file of zeros that git's index calls unchanged is written again", async () => {
    await tearTracked("app.txt");
    writeJournal({ phase: "mixed" });
    expect((await boot())?.code).toBe(0);
    await expectOldRuns();
  });

  it("an empty HEAD and index, and git's lock files, do not stop the take-back", async () => {
    await mixedDisk();
    const git = join(fx.repo, ".git");
    writeFileSync(join(git, "HEAD"), "");
    writeFileSync(join(git, "index"), "");
    mkdirSync(join(git, "refs", "tags"), { recursive: true });
    for (const lock of [
      "index.lock",
      "HEAD.lock",
      "packed-refs.lock",
      "shallow.lock",
      join("refs", "tags", `${TAG}.lock`),
    ])
      writeFileSync(join(git, lock), "");
    writeJournal({ phase: "mixed" });
    expect((await boot())?.code).toBe(0);
    await expectOldRuns();
    expect(
      readdirSync(git, { recursive: true }).filter((f) =>
        String(f).endsWith(".lock"),
      ),
    ).toHaveLength(0);
  });

  it("node_modules is made again, not repaired", async () => {
    await mixedDisk();
    writeFileSync(join(fx.repo, "node_modules", "torn"), "\0\0\0\0");
    writeJournal({ phase: "mixed" });
    expect((await boot())?.code).toBe(0);
    await expectOldRuns();
    expect(existsSync(join(fx.repo, "node_modules", "torn"))).toBe(false);
  });

  it("packages that the update put in Bun's cache go, and older ones stay", async () => {
    const cache = join(fx.env.HOME!, ".bun", "install", "cache");
    const add = (name: string) => {
      const dir = join(cache, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "package.json"), "{}");
      // A package's files carry the times of its archive.
      const packed = new Date("2020-01-01T00:00:00Z");
      utimesSync(join(dir, "package.json"), packed, packed);
      utimesSync(dir, packed, packed);
    };
    add("kept@1.0.0");
    add("@scope/kept@1.0.0");
    await Bun.sleep(1100);
    const started = Math.floor(Date.now() / 1000);
    await Bun.sleep(1100);
    add("new@2.0.0");
    add("@scope/new@2.0.0");
    await mixedDisk();
    writeJournal({ phase: "mixed", started });
    expect((await boot())?.code).toBe(0);
    await expectOldRuns();
    const left = [
      "kept@1.0.0",
      "new@2.0.0",
      "@scope/kept@1.0.0",
      "@scope/new@2.0.0",
    ].filter((n) => existsSync(join(cache, n)));
    expect(left).toEqual(["kept@1.0.0", "@scope/kept@1.0.0"]);
  });
});

describe("a checkout that is not the update's any more", () => {
  beforeEach(() => box());

  it("a person moved it to another commit: it is left alone, and the office starts from it", async () => {
    await sh(
      fx.repo,
      "git checkout -q --detach && echo mine > app.txt && git commit -qam mine",
    );
    const mine = head();
    expect([fx.oldCommit, fx.newCommit]).not.toContain(mine);
    writeFileSync(join(fx.repo, "notes.txt"), "work in progress\n");
    writeJournal({ phase: "mixed" });
    const r = await boot();
    expect(r?.code).toBe(0);
    expect(head()).toBe(mine);
    expect(readFileSync(join(fx.repo, "notes.txt"), "utf8")).toBe(
      "work in progress\n",
    );
    expect(builds()).toEqual([]);
    expect(world().modules).toBe("old");
    expect(readJournal()).toBeNull();
    // It started, whatever the person's tree holds.
    expect(officeStarts().at(-1)).toMatchObject({ app: "mine" });
    expect(status().result).toBe("failed");
  });

  it("a journal that names a commit the checkout does not have does not keep the office down", async () => {
    // For example a checkout that was cloned again.
    writeJournal({ phase: "mixed", commit: "a".repeat(40) });
    const r = await boot();
    expect(r?.again).not.toBe(true);
    expect(builds()).toEqual([]);
    expect(answers()).toBe(true);
  });
});

// For example no memory, or a user database that is not up yet at boot. 1 is
// also git's answer for a missing object, and runuser's own failure.
for (const exit of [1, 128])
  it(`a git that cannot run at all (exit ${exit}) does not make the resume drop the journal`, async () => {
    await box();
    await mixedDisk();
    writeJournal({ phase: "mixed" });
    const git = join(fx.base, "bin", "git");
    writeFileSync(git, `#!/bin/sh\nexit ${exit}\n`, { mode: 0o755 });
    const first = await boot();
    expect(first?.again).toBe(true);
    expect(journalValue("commit")).toBe(fx.oldCommit);
    expect(officeStarts()).toEqual(["refused"]);

    // Nor an update that a person starts then.
    const journal = readJournal();
    expect((await update()).code).not.toBe(0);
    expect(readJournal()).toBe(journal);

    rmSync(git);
    expect((await resume())?.code).toBe(0);
    await expectOldRuns();
  });

describe("an office that must not start", () => {
  it("disabled: the disk is put back, and nothing starts or tries again", async () => {
    await box();
    await mixedDisk();
    writeJournal({ phase: "mixed" });
    fx.env.STUB_DISABLED = "1";
    expect((await boot())?.code).toBe(0);
    expect(world()).toEqual(whole("old"));
    expect(officeStarts()).toEqual([]);
    expect(journalValue("phase")).toBe("restored");
  });

  it("disabled with the new release whole: it stays unproven, and nothing starts", async () => {
    await box();
    writeJournal({ phase: "whole" });
    fx.env.STUB_DISABLED = "1";
    expect((await boot())?.code).toBe(0);
    expect(officeStarts()).toEqual([]);
    expect(journalValue("phase")).toBe("whole");
    expect(readRecord()).toBeNull();
  });

  // lockdown --stop disables the unit, and a journal that the resume cannot
  // use is no reason to start it.
  for (const [why, commit] of [
    ["names no commit of the checkout", "a".repeat(40)],
    ["is from before a person moved the checkout", null],
  ] as const) {
    it(`disabled, with a journal that ${why}: nothing starts`, async () => {
      await box();
      if (commit) writeJournal({ phase: "mixed", commit });
      else {
        await sh(
          fx.repo,
          "git checkout -q --detach && echo mine > app.txt && git commit -qam mine",
        );
        writeJournal({ phase: "mixed" });
      }
      fx.env.STUB_DISABLED = "1";
      expect((await boot())?.code).toBe(0);
      expect(officeStarts()).toEqual([]);
      expect(readJournal()).toBeNull();
    });
  }

  // Neither release of the fixture has locked mode (server/lockdown.ts), so
  // each would start unlocked.
  for (const phase of ["mixed", "whole"]) {
    it(`locked, from phase ${phase}, with no release that has locked mode: it stays down`, async () => {
      await box();
      await mixedDisk();
      if (phase === "whole") {
        writeRelease("node_modules", "new\n");
        writeRelease(join("ui", "dist"), "new\n");
      }
      writeFileSync(join(fx.stateRoot, "LOCKDOWN"), "");
      writeJournal({ phase });
      const r = await boot();
      expect(r?.code).toBe(0);
      expect(answers()).toBe(false);
      expect(officeStarts().filter((s) => s !== "refused")).toEqual([]);
      expect(journalValue("phase")).toBe("back");
      expect(status().result).toBe("failed");
      expect(status().phase).toBe("recovery-failed");
    });
  }

  it("locked, with a new release that has locked mode: it lands and runs", async () => {
    await box({ "server/lockdown.ts": "export {};\n" });
    await mixedDisk();
    writeRelease("node_modules", "new\n");
    writeRelease(join("ui", "dist"), "new\n");
    writeFileSync(join(fx.stateRoot, "LOCKDOWN"), "");
    writeJournal({ phase: "whole" });
    expect((await boot())?.code).toBe(0);
    expect(answers()).toBe(true);
    expect(world()).toEqual(whole("new"));
    expect(readRecord()).toBe(TAG);
    expect(readJournal()).toBeNull();
  });
});

it("a busy office on the old release, already back: the resume waits for its answer and does not restart it", async () => {
  await buildFixture({ lateReadyPolls: 1 });
  trackWorld();
  expect((await armResume()).code).toBe(0);
  writeJournal({ phase: "restored" });
  expect((await resume())?.code).toBe(0);
  expect(serviceOps()).toEqual([]);
  await expectOldRuns();
});

describe("the resume and a live updater", () => {
  beforeEach(() => box());

  async function whileLocked<T>(body: () => Promise<T>): Promise<T> {
    const held = join(fx.base, "held");
    const go = join(fx.base, "go");
    const holder = Bun.spawn([
      "flock",
      join(fx.statusDir, "lock"),
      "sh",
      "-c",
      `: > ${held}; until [ -e ${go} ]; do sleep 0.05; done`,
    ]);
    while (!existsSync(held)) await Bun.sleep(10);
    try {
      return await body();
    } finally {
      writeFileSync(go, "");
      await holder.exited;
    }
  }

  // Runs the program itself: the unit's condition skips it with no journal.
  async function program(): Promise<number> {
    return await Bun.spawn(["bash", UPDATE_SH, "--resume"], {
      env: fx.env,
      stdout: "ignore",
      stderr: "ignore",
    }).exited;
  }

  it("with no journal, it ends well and never takes the lock", async () => {
    expect(await whileLocked(program)).toBe(0);
  });

  it("with the lock taken, it changes nothing and comes back later", async () => {
    await mixedDisk();
    writeJournal({ phase: "mixed" });
    const journal = readJournal();
    expect(await whileLocked(program)).toBe(1);
    expect(readJournal()).toBe(journal);
    expect(builds()).toEqual([]);
    expect(world().app).toBe("new");
  });
});

describe("the repair of a box that is on the release already", () => {
  beforeEach(async () => {
    // The checkout is on the release, with no record of its tag.
    await buildFixture({});
    trackWorld();
    await sh(fx.repo, `git checkout -q --detach ${fx.newCommit}`);
    writeRelease("node_modules", "new\n");
    writeRelease(join("ui", "dist"), "new\n");
  });

  it("a cut between its stop and its start: the office runs after one boot, with no rebuild", async () => {
    const cut = await update(["KILL|1|systemctl --user start isomux*"]);
    expect(cut.signal).toBe("SIGKILL");
    // Its dependency sync can leave dpkg and Caddy half done, so it needs a
    // journal too.
    expect(journalValue("phase")).toBe("deps");
    expect(journalValue("commit")).toBe(fx.newCommit);
    expect((await boot())?.code).toBe(0);
    expect(answers()).toBe(true);
    expect(world()).toEqual(whole("new"));
    expect(builds()).toEqual([]);
    expect(readJournal()).toBeNull();
  });

  it("removes its journal when it lands", async () => {
    expect((await update()).code).toBe(0);
    expect(status().result).toBe("ok");
    expect(readJournal()).toBeNull();
  });
});

describe("a journal that cannot be written", () => {
  // The write of the phase after `phase` fails, as on a full disk.
  const failJournalAfter = (phase: string) =>
    failJournalWhile(`grep -qx 'phase=${phase}' "${journalPath()}"`);
  // Each write fails while this command succeeds.
  function failJournalWhile(test: string): void {
    const real = Bun.which("mktemp", { PATH: process.env.PATH ?? "" })!;
    writeFileSync(
      join(fx.base, "bin", "mktemp"),
      `#!/usr/bin/env bash
if [[ $* == *update-journal* ]] && ${test} 2>/dev/null; then
  echo "journal write (failed by the test)" >> "$STUB_LOG"; exit 1
fi
exec ${real} "$@"
`,
      { mode: 0o755 },
    );
  }
  const failedWrite = () =>
    stubCalls().some((l) => l.endsWith("(failed by the test)"));

  it("before the checkout: the checkout is not touched", async () => {
    await buildFixture({});
    trackWorld();
    failJournalAfter("deps");
    const r = await update();
    expect(failedWrite()).toBe(true);
    expect(r.code).not.toBe(0);
    expect(world()).toEqual(whole("old"));
    expect(head()).toBe(fx.oldCommit);
    expect(answers()).toBe(true);
    expect(builds()).toEqual([]);
  });

  it("an older updater's journal: the office does not start from the mix, and runs once there is space", async () => {
    await box();
    await mixedDisk();
    writeFileSync(journalPath(), `commit=${fx.oldCommit}\nbun=${OLD_BUN}\n`);
    failJournalWhile("true");
    const first = await boot();
    expect(failedWrite()).toBe(true);
    expect(first?.again).toBe(true);
    expect(officeStarts()).toEqual(["refused"]);

    rmSync(join(fx.base, "bin", "mktemp"));
    expect((await resume())?.code).toBe(0);
    await expectOldRuns();
  });

  it("until the new packages are gone: the take-back frees the space itself", async () => {
    await box();
    await mixedDisk();
    const big = join(fx.repo, "node_modules", "big");
    writeFileSync(big, "");
    writeJournal({ phase: "mixed" });
    failJournalWhile(`test -e "${big}"`);
    expect((await boot())?.code).toBe(0);
    await expectOldRuns();
  });

  it("before a rollback: the new release stays whole, and the resume takes it back later", async () => {
    await buildFixture({});
    trackWorld({ bad: "new" });
    failJournalAfter("whole");
    const r = await update();
    expect(failedWrite()).toBe(true);
    expect(r.code).not.toBe(0);
    expect(world()).toEqual(whole("new"));
    expect(journalValue("phase")).toBe("whole");
    expect(status().phase).toBe("recovery-failed");

    rmSync(join(fx.base, "bin", "mktemp"));
    expect((await resume())?.code).toBe(0);
    await expectOldRuns();
  });
});

describe("lock files that a cut left before the journal", () => {
  beforeEach(async () => {
    await buildFixture({});
    trackWorld();
  });

  it("in the updater's own repository: the next update removes them", async () => {
    signalStub("git");
    await update(["KILL|1|git * fetch *"]);
    const trust = join(fx.statusDir, "trust.git");
    expect(existsSync(trust)).toBe(true);
    mkdirSync(join(trust, "refs", "tags"), { recursive: true });
    writeFileSync(join(trust, "shallow.lock"), "");
    writeFileSync(join(trust, "refs", "tags", `${TAG}.lock`), "");
    expect((await update()).code).toBe(0);
    expect(status().result).toBe("ok");
  });

  it("in the checkout, from before this boot: the next update removes them", async () => {
    const tags = join(fx.repo, ".git", "refs", "tags");
    mkdirSync(tags, { recursive: true });
    const lock = join(tags, `${TAG}.lock`);
    writeFileSync(lock, "");
    const past = new Date("2020-01-01T00:00:00Z");
    utimesSync(lock, past, past);
    expect((await update()).code).toBe(0);
    expect(status().result).toBe("ok");
  });
});

it("the office is down and the unit's journal is gone: nothing runs", async () => {
  await box();
  officeDown();
  expect(await resume()).toBeNull();
});
