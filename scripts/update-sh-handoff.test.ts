// scripts/update.sh: an update that fails and cannot undo itself starts the
// resume itself, and an update to a second release that begins on what the
// first one left (task 16627d00). The machine is scripts/update-sh-boot.ts.
import { describe, it, expect } from "bun:test";
import { writeFileSync } from "fs";
import { join } from "path";
import {
  buildFixture,
  fx,
  head,
  OLD_BUN,
  readJournal,
  resumeStarts,
  signalStub,
  status,
  stubCalls,
  UPDATE_SH,
  useUpdateFixture,
} from "./update-sh-fixture.ts";
import {
  answers,
  boot,
  journalValue,
  laterRelease,
  mixedStarts,
  resume,
  TAG,
  trackWorld,
  update,
  whole,
  world,
} from "./update-sh-boot.ts";

useUpdateFixture();

async function box(newFiles?: Record<string, string>): Promise<void> {
  await buildFixture({ newFiles });
  trackWorld();
}

function expectRuns(release: "old" | "new"): void {
  expect(world()).toEqual(whole(release, OLD_BUN));
  expect(head()).toBe(release === "new" ? fx.newCommit : fx.oldCommit);
  expect(answers()).toBe(true);
  expect(mixedStarts()).toEqual([]);
  expect(readJournal()).toBeNull();
}

describe("the end of a run starts the resume", () => {
  it("after a rollback that failed, with the lock released", async () => {
    await box({ BREAK_BUILD: "1" });
    fx.env.BREAK_OLD_INSTALL = "1";
    expect((await update()).code).not.toBe(0);
    expect(journalValue("phase")).toBe("back");
    expect(resumeStarts()).toEqual(["free"]);

    delete fx.env.BREAK_OLD_INSTALL;
    expect((await resume())?.code).toBe(0);
    expectRuns("old");
  });

  it("after a run that ended before its first change, on an earlier run's half", async () => {
    await box();
    await update(["KILL|1|bun run build:ui*"]);
    expect(resumeStarts()).toEqual([]);
    // No such release.
    expect((await update([], "v2026.7.29")).code).not.toBe(0);
    expect(status().phase).toBe("fetch");
    expect(resumeStarts()).toEqual(["free"]);
  });
});

describe("the end of a run does not start the resume", () => {
  it("after an update that landed", async () => {
    await box();
    expect((await update()).code).toBe(0);
    expect(resumeStarts()).toEqual([]);
  });

  it("after a rollback that worked", async () => {
    await box({ BREAK_BUILD: "1" });
    expect((await update()).code).not.toBe(0);
    expect(resumeStarts()).toEqual([]);
    expectRuns("old");
  });

  it("when another run holds the lock", async () => {
    await box();
    await update(["KILL|1|bun run build:ui*"]);
    const holder = Bun.spawn(
      ["flock", join(fx.statusDir, "lock"), "sh", "-c", "echo held; read x"],
      { stdin: "pipe", stdout: "pipe" },
    );
    await holder.stdout.getReader().read();
    try {
      expect(
        await Bun.spawn(["bash", UPDATE_SH, TAG], {
          env: fx.env,
          stdout: "ignore",
          stderr: "ignore",
        }).exited,
      ).not.toBe(0);
    } finally {
      await holder.stdin.end();
      await holder.exited;
    }
    expect(resumeStarts()).toEqual([]);
  });

  // The message promises the end of the update at the next boot only when a
  // journal is there for it.
  for (const [step, at, journal] of [
    ["the fetch", "TERM|1|git * fetch *", null],
    ["the setup of the resume", "TERM|1|systemctl --user enable *", null],
    ["the build", "TERM|1|bun run build:ui*", "mixed"],
  ] as const) {
    it(`in a shutdown at ${step}`, async () => {
      await box();
      signalStub("git");
      fx.env.SYSTEM_STATE = "stopping";
      const r = await update([at]);
      expect(r.sent).toHaveLength(1);
      expect(r.code).not.toBe(0);
      expect(journalValue("phase")).toBe(journal);
      expect(resumeStarts()).toEqual([]);
      expect(/by itself/.test(status().message!)).toBe(journal !== null);
    });
  }
});

describe("an update to a later release, on the whole release of a cut one", () => {
  // The checkout goes back to the old commit under a journal that says so.
  // A cut at the first journal write leaves the first target, which lands. A
  // cut at the second one comes after the checkout moved.
  for (const [nth, lands] of [
    [1, "new"],
    [2, "old"],
  ] as const) {
    it(`and a cut at its journal write ${nth}: the ${lands} release runs`, async () => {
      await box();
      await update(["KILL|1|systemctl --user stop isomux*"]);
      expect(journalValue("phase")).toBe("whole");
      await laterRelease("v2026.7.21");
      signalStub("sync");
      const cut = await update(
        [`KILL|${nth}|sync *.update-journal.*`],
        "v2026.7.21",
      );
      expect(cut.signal).toBe("SIGKILL");
      expect(journalValue("target_commit")).toBe(fx.newCommit);
      expect((await boot())?.code).toBe(0);
      expectRuns(lands);
    });
  }
});

it("the link that starts the resume at a boot is on the disk before the first change", async () => {
  await box();
  const real = Bun.which("sync", { PATH: process.env.PATH ?? "" });
  writeFileSync(
    join(fx.base, "bin", "sync"),
    `#!/usr/bin/env bash
echo "sync $*" >> "$STUB_LOG"
exec ${real} "$@"
`,
    { mode: 0o755 },
  );
  await update(["KILL|1|bun install *"]);
  const calls = stubCalls();
  const enabled = calls.findIndex((l) =>
    / enable .*isomux-update-resume/.test(l),
  );
  expect(enabled).toBeGreaterThan(-1);
  expect(calls.slice(enabled).some((l) => /^sync .*\.wants\b/.test(l))).toBe(
    true,
  );
});
