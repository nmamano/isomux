// scripts/update.sh: a power cut or a restart of the machine at each step of
// an update, then one boot, and nobody runs the update again (task 16627d00).
// The machine is scripts/update-sh-boot.ts. Every case asserts where the cut
// came (the journal's phase), so a cut that missed its step fails.
import { describe, it, expect } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import {
  buildFixture,
  bunModeInstaller,
  fx,
  head,
  OLD_BUN,
  PIN,
  pinnedRelease,
  porcelain,
  progress,
  readJournal,
  readRecord,
  signalStub,
  status,
  stubCalls,
  useUpdateFixture,
  writeRecord,
} from "./update-sh-fixture.ts";
import {
  answers,
  boot,
  journalValue,
  laterRelease,
  mixedStarts,
  officeCrashes,
  officeStarts,
  resume,
  TAG,
  trackWorld,
  update,
  whole,
  world,
  type Release,
} from "./update-sh-boot.ts";

useUpdateFixture();

// The office answers on one whole release, and nothing is left to do.
async function expectRuns(release: Release): Promise<void> {
  expect(world()).toEqual(whole(release, release === "new" ? PIN : OLD_BUN));
  expect(answers()).toBe(true);
  expect(head()).toBe(release === "new" ? fx.newCommit : fx.oldCommit);
  expect(await porcelain()).toBe("");
  expect(readJournal()).toBeNull();
  expect(mixedStarts(PIN)).toEqual([]);
}

const REFRESH = "KILL|1|git *cat-file -p *:scripts/update.sh";

// [the step the cut comes at, the signal line, the phase the disk then has,
// the release that must run after the boot].
const FORWARD: [string, string, string, Release][] = [
  ["the checkout", "KILL|1|git * checkout *", "mixed", "old"],
  ["the install", "KILL|1|bun install *", "mixed", "old"],
  ["the UI build", "KILL|1|bun run build:ui*", "mixed", "old"],
  ["the stop", "KILL|1|systemctl --user stop isomux*", "whole", "new"],
  ["the start", "KILL|1|systemctl --user start isomux*", "whole", "new"],
  ["the readiness check", "KILL|2|curl *readyz*", "whole", "new"],
  ["finalize", REFRESH, "landed", "new"],
];

// The same for an update to a release that never answers.
const BACK: [string, string, string][] = [
  ["the new release's start", "KILL|1|systemctl --user start isomux*", "whole"],
  ["the rollback's checkout", "KILL|2|git * checkout *", "back"],
  ["the rollback's install", "KILL|2|bun install *", "back"],
  ["the rollback's UI build", "KILL|2|bun run build:ui*", "back"],
  ["the rollback's start", "KILL|2|systemctl --user start isomux*", "restored"],
];

async function updateBox(bad?: Release, extra: Record<string, string> = {}) {
  await buildFixture({ newFiles: pinnedRelease(extra) });
  trackWorld({ newBun: PIN, bad });
  writeRecord("v2026.7.1\n");
  signalStub("git");
  signalStub("curl");
}

describe("a power cut in an update, then one boot", () => {
  for (const [step, at, phase, lands] of FORWARD) {
    it(`at ${step}: the ${lands} release runs`, async () => {
      await updateBox();
      const cut = await update([at]);
      expect(cut.signal).toBe("SIGKILL");
      expect(cut.sent).toHaveLength(1);
      expect(journalValue("phase")).toBe(phase);

      const r = await boot();
      expect(r?.code).toBe(0);
      await expectRuns(lands);
      expect(status().result).toBe(lands === "new" ? "ok" : "failed");
      // The office server and its tabs read the end of the attempt.
      expect(progress().result).toBe(lands === "new" ? "ok" : "failed");
      expect(progress().target).toBe(TAG);
      if (lands === "new") {
        expect(readRecord()).toBe(TAG);
        // Not the new release: finalize may have run once before the cut.
        expect(
          readFileSync(join(fx.statusDir, "previous-release"), "utf8").trim(),
        ).toBe("v2026.7.1");
      } else {
        expect(readRecord()).toBe("v2026.7.1");
      }
      // It never ran the update again.
      expect(stubCalls().filter((l) => / stop isomux/.test(l)).length).toBe(
        step === "the checkout" ||
          step === "the install" ||
          step === "the UI build"
          ? 0
          : 1,
      );
    });
  }

  it("in the dependency phase, after the Bun switch: the old release starts on its own Bun, with no rebuild", async () => {
    await buildFixture({
      newFiles: pinnedRelease(
        {},
        bunModeInstaller().replace(
          /exit 0\n$/,
          'kill -KILL "$(cat "@BASE@/signal/updater.pid")"\nexit 1\n',
        ),
      ),
    });
    trackWorld({ newBun: PIN });
    const cut = await update();
    expect(cut.signal).toBe("SIGKILL");
    expect(world()).toEqual({ ...whole("old"), bun: PIN });
    expect(journalValue("phase")).toBe("deps");

    const r = await boot();
    expect(r?.code).toBe(0);
    await expectRuns("old");
    expect(status().result).toBe("failed");
    // The checkout was never touched, so nothing is installed or built.
    expect(stubCalls().filter((l) => /^bun (install|run)/.test(l))).toEqual([]);
  });

  // The deps cut above, for the cases that need more of it.
  async function cutAfterBunSwitch(): Promise<void> {
    await buildFixture({
      newFiles: pinnedRelease(
        {},
        bunModeInstaller().replace(
          /exit 0\n$/,
          'kill -KILL "$(cat "@BASE@/signal/updater.pid")"\nexit 1\n',
        ),
      ),
    });
    trackWorld({ newBun: PIN });
    signalStub("git");
    expect((await update()).signal).toBe("SIGKILL");
    expect(world()).toEqual({ ...whole("old"), bun: PIN });
  }
  // The office answers on the old release, after one start on the wrong Bun.
  function expectOldAgain(): void {
    expect(mixedStarts(PIN)).toHaveLength(1);
    expect(world()).toEqual(whole("old"));
    expect(answers()).toBe(true);
    expect(readJournal()).toBeNull();
  }

  it("in the dependency phase, with an office that crashed and started on the new Bun: it starts again on its own", async () => {
    // It answers there: only the time of its start tells it from the office
    // that ran before the update.
    await cutAfterBunSwitch();
    fx.env.MIX_ANSWERS = "1";
    await officeCrashes();
    expect(answers()).toBe(true);
    expect((await resume())?.code).toBe(0);
    expectOldAgain();
    expect(officeStarts().at(-1)).toMatchObject(whole("old"));
  });

  it("in the dependency phase, then a resume that dies before it puts Bun back: the next one starts the office again", async () => {
    // systemd starts the office when the resume that held it dies.
    await cutAfterBunSwitch();
    const first = await boot(["KILL|1|git * describe *"]);
    expect(first?.signal).toBe("SIGKILL");
    expect(answers()).toBe(false);
    expect((await resume())?.code).toBe(0);
    expectOldAgain();
  });

  it("in a second update, to a later release, that began on the first one's half: the old release runs", async () => {
    await updateBox();
    await update(["KILL|1|bun run build:ui*"]);
    expect(head()).toBe(fx.newCommit);
    // The checkout is at the first target, and the journal names the second.
    const later = await laterRelease("v2026.7.21");
    const cut = await update(["KILL|1|git * checkout *"], "v2026.7.21");
    expect(cut.signal).toBe("SIGKILL");
    expect(journalValue("target_commit")).toBe(later);
    expect(journalValue("commit")).toBe(fx.oldCommit);

    expect((await boot())?.code).toBe(0);
    await expectRuns("old");
  });

  for (const [step, at, phase] of BACK) {
    it(`at ${step}, with a new release that never answers: the old release runs`, async () => {
      await updateBox("new");
      const cut = await update([at]);
      expect(cut.signal).toBe("SIGKILL");
      expect(journalValue("phase")).toBe(phase);

      const r = await boot();
      expect(r?.code).toBe(0);
      await expectRuns("old");
      expect(status().result).toBe("failed");
      expect(readRecord()).toBe("v2026.7.1");
    });
  }

  it("in the rollback of a failed build: the old release runs", async () => {
    await updateBox(undefined, { BREAK_BUILD: "1" });
    const cut = await update(["KILL|2|bun install *"]);
    expect(cut.signal).toBe("SIGKILL");
    expect(journalValue("phase")).toBe("back");
    expect((await boot())?.code).toBe(0);
    await expectRuns("old");
  });

  for (const step of [
    "KILL|1|git * checkout *",
    "KILL|1|bun install *",
    "KILL|1|bun run build:ui*",
  ]) {
    it(`and a second cut in the take-back (${step.split("|")[2]}): the next boot finishes it`, async () => {
      await updateBox();
      await update(["KILL|1|bun run build:ui*"]);
      expect(journalValue("phase")).toBe("mixed");
      const second = await boot([step]);
      expect(second?.signal).toBe("SIGKILL");
      expect(answers()).toBe(false);

      expect((await boot())?.code).toBe(0);
      await expectRuns("old");
    });
  }

  it("the office starts under a progress record of a live resume, never of the dead updater", async () => {
    // The server audits a "running" record with a dead updater as a failed
    // attempt when it boots.
    await updateBox();
    await update(["KILL|1|systemctl --user start isomux*"]);
    await boot();
    const start = officeStarts().at(-1);
    expect(start).toMatchObject({ progress: "running", updater: "alive" });
    expect(progress().result).toBe("ok");
  });
});

// A TERM while systemd stops the machine. A rollback would race the shutdown.
describe("a clean restart of the machine in an update", () => {
  for (const [step, at, phase, lands] of [
    ["the UI build", "TERM|1|bun run build:ui*", "mixed", "old"],
    ["the readiness check", "TERM|2|curl *readyz*", "whole", "new"],
  ] as [string, string, string, Release][]) {
    it(`at ${step}: the updater stops at once, and the ${lands} release runs after the boot`, async () => {
      await updateBox();
      fx.env.SYSTEM_STATE = "stopping";
      const stopped = await update([at]);
      delete fx.env.SYSTEM_STATE;
      expect(stopped.sent).toHaveLength(1);
      expect(stopped.code).not.toBe(0);
      expect(journalValue("phase")).toBe(phase);
      // Nothing of a rollback ran.
      expect(world().app).toBe("new");
      expect(
        stubCalls().filter((l) => l.startsWith("bun install")),
      ).toHaveLength(1);

      expect((await boot())?.code).toBe(0);
      await expectRuns(lands);
    });
  }

  it("in the rollback of a failed build: the updater ends in it, and the next boot finishes it", async () => {
    await updateBox(undefined, { BREAK_BUILD: "1" });
    fx.env.SHUTDOWN_WITH_SIGNAL = "1";
    const stopped = await update(["TERM|2|bun install *"]);
    delete fx.env.SHUTDOWN_WITH_SIGNAL;
    expect(stopped.sent).toHaveLength(1);
    expect(stopped.code).not.toBe(0);
    expect(journalValue("phase")).toBe("back");
    // The rollback did not go on to its UI build.
    expect(
      stubCalls().filter((l) => l.startsWith("bun run build:ui")),
    ).toHaveLength(1);
    expect((await boot())?.code).toBe(0);
    await expectRuns("old");
  });

  it("in the take-back at boot: the resume stops at once and says no success, and the next boot finishes it", async () => {
    await updateBox();
    await update(["KILL|1|bun run build:ui*"]);
    const r = await boot(["TERM|1|bun install *"]);
    expect(r?.sent).toHaveLength(1);
    expect(r?.code).not.toBe(0);
    expect(status().result).not.toBe("ok");
    expect(journalValue("phase")).toBe("back");
    expect(
      stubCalls().filter((l) => l.startsWith("bun run build:ui")),
    ).toHaveLength(1);
    expect((await boot())?.code).toBe(0);
    await expectRuns("old");
  });
});

// The updater is killed and the machine stays up: OnFailure= starts the
// resume.
describe("a killed updater with no restart of the machine", () => {
  it("while the old office still runs: the old release is put back under it, with no stop", async () => {
    await updateBox();
    await update(["KILL|1|bun run build:ui*"]);
    expect(answers()).toBe(true);
    const r = await resume();
    expect(r?.code).toBe(0);
    await expectRuns("old");
    expect(stubCalls().filter((l) => / (stop|start) isomux/.test(l))).toEqual(
      [],
    );
  });

  it("between the stop and the start: the new release starts", async () => {
    await updateBox();
    await update(["KILL|1|systemctl --user start isomux*"]);
    expect(answers()).toBe(false);
    expect((await resume())?.code).toBe(0);
    await expectRuns("new");
  });

  it("in a rollback with the office stopped: the old release starts", async () => {
    await updateBox("new");
    await update(["KILL|2|bun install *"]);
    expect(answers()).toBe(false);
    expect((await resume())?.code).toBe(0);
    await expectRuns("old");
  });
});

describe("the office's start on a mixed disk", () => {
  it("is refused while the take-back fails, and the resume runs until it works", async () => {
    await updateBox();
    await update(["KILL|1|bun run build:ui*"]);
    fx.env.BREAK_OLD_INSTALL = "1";
    const first = await boot();
    expect(first?.again).toBe(true);
    expect(answers()).toBe(false);
    expect(officeStarts()).toEqual(["refused"]);
    expect(status().result).toBe("failed");
    expect(status().phase).toBe("recovery-failed");

    delete fx.env.BREAK_OLD_INSTALL;
    const second = await resume();
    expect(second?.code).toBe(0);
    await expectRuns("old");
  });

  it("an office that dies during the rollback of a failed build runs again after it", async () => {
    // systemd does not try a refused start again.
    await updateBox(undefined, { BREAK_BUILD: "1" });
    fx.env.OFFICE_DIES_IN_OLD_INSTALL = "1";
    const r = await update();
    expect(r.code).not.toBe(0);
    await expectRuns("old");
  });
});

// Left alone, it would run the old release on the new Bun.
for (const [end, extra, at] of [
  ["a failed build", { BREAK_BUILD: "1" }, []],
  ["a killed updater", {}, ["KILL|1|bun install *"]],
] as const)
  it(`${end} with an office that started again since the Bun switch: the way back starts it again`, async () => {
    await buildFixture({
      newFiles: pinnedRelease(
        extra,
        bunModeInstaller().replace(
          /exit 0\n$/,
          'date +%s > "@BASE@/office-since"\nexit 0\n',
        ),
      ),
    });
    trackWorld({ newBun: PIN });
    expect((await update([...at])).code).not.toBe(0);
    if (at.length === 0) {
      expect(status().phase).toBe("build");
    } else {
      expect(journalValue("phase")).toBe("mixed");
      expect((await resume())?.code).toBe(0);
    }
    await expectRuns("old");
    expect(officeStarts()).toHaveLength(1);
  });

it("a second stop signal that reaches the rollback's own commands does not end the rollback", async () => {
  await updateBox(undefined, { BREAK_BUILD: "1" });
  fx.env.TERM_IN_OLD_INSTALL = "1";
  const r = await update();
  expect(r.code).not.toBe(0);
  expect(status().phase).toBe("build");
  await expectRuns("old");
});

describe("the old release does not answer after the take-back", () => {
  it("the resume keeps it and only looks again, with no second rebuild", async () => {
    await updateBox();
    await update(["KILL|1|bun run build:ui*"]);
    fx.env.BAD_RELEASE = "old";
    const first = await boot();
    expect(first?.again).toBe(true);
    expect(journalValue("phase")).toBe("restored");
    expect(status().phase).toBe("recovery-failed");
    expect(world()).toEqual(whole("old"));
    const builds = () =>
      stubCalls().filter((l) => /^bun (install|run build:ui)/.test(l)).length;
    const before = builds();

    // The next try starts it again: a running office that does not answer
    // can have loaded something else.
    delete fx.env.BAD_RELEASE;
    expect((await resume())?.code).toBe(0);
    expect(builds()).toBe(before);
    await expectRuns("old");
  });
});

describe("what is on the disk before the journal says so", () => {
  // The kernel may write the journal before the files it is about.
  function syncStub(): void {
    const real = Bun.which("sync", { PATH: process.env.PATH ?? "" })!;
    writeFileSync(
      join(fx.base, "bin", "sync"),
      `#!/usr/bin/env bash
echo "sync $* phase=$(sed -n 's/^phase=//p' "${join(fx.statusDir, "update-journal")}" 2>/dev/null)" >> "$STUB_LOG"
exec ${real} "$@"
`,
      { mode: 0o755 },
    );
  }
  const flushed = (phase: string) => {
    const calls = stubCalls();
    const built = calls.findLastIndex((l) => l.startsWith("bun run build:ui"));
    return calls
      .slice(built)
      .some(
        (l) =>
          /^sync (-f|--file-system) /.test(l) &&
          l.split(" ").includes(fx.repo) &&
          l.endsWith(`phase=${phase}`),
      );
  };

  it("the new release is flushed before the journal calls it whole", async () => {
    await updateBox();
    syncStub();
    await update(["KILL|1|systemctl --user stop isomux*"]);
    expect(journalValue("phase")).toBe("whole");
    expect(flushed("mixed")).toBe(true);
  });

  it("the old release is flushed before the journal calls it restored", async () => {
    await updateBox("new");
    syncStub();
    await update(["KILL|2|systemctl --user start isomux*"]);
    expect(journalValue("phase")).toBe("restored");
    expect(flushed("back")).toBe(true);
  });

  // With the journal gone, no resume corrects them: the server shows a record
  // that still says "running" as a failed update.
  for (const [who, cut] of [
    ["the update", null],
    ["the resume after a cut", REFRESH],
  ] as const)
    it(`${who} flushes that the update landed before it removes the journal`, async () => {
      await updateBox();
      const log = join(fx.base, "last-words.log");
      for (const name of ["sync", "rm"])
        writeFileSync(
          join(fx.base, "bin", name),
          `#!/usr/bin/env bash
r() { sed -n 's/.*"result":"\\([a-z]*\\)".*/\\1/p' "${fx.statusDir}/$1.json"; }
echo "${name} $* status=$(r status) progress=$(r progress)" >> "${log}"
exec ${Bun.which(name, { PATH: process.env.PATH ?? "" })} "$@"
`,
          { mode: 0o755 },
        );
      if (cut) {
        expect((await update([cut])).signal).toBe("SIGKILL");
        expect(journalValue("phase")).toBe("landed");
        rmSync(log);
        expect((await boot())?.code).toBe(0);
      } else expect((await update()).code).toBe(0);
      const calls = readFileSync(log, "utf8").trim().split("\n");
      const gone = calls.findIndex((l) => /^rm .*\/update-journal /.test(l));
      expect(gone).toBeGreaterThan(-1);
      for (const file of ["status", "progress"])
        expect(
          calls
            .slice(0, gone)
            .filter(
              (l) =>
                l.startsWith("sync ") &&
                l.includes(` ${file}=ok`) &&
                (/ (-f|--file-system) /.test(l) || l.includes(`/${file}.json`)),
            ),
        ).not.toEqual([]);
    });
});

it("a box with no interrupted update boots its office, and the resume does not run", async () => {
  await updateBox();
  expect((await update()).code).toBe(0);
  expect(readJournal()).toBeNull();
  expect(await boot()).toBeNull();
  await expectRuns("new");
  expect(existsSync(join(fx.statusDir, "resume-updater"))).toBe(true);
});
