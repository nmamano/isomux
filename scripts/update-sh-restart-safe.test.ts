// scripts/update.sh: when its progress record says that a restart of the
// server is safe (task 4c57a02f). The office's update screen and the page that
// Caddy shows offer a restart only on that word. That a restart then does end
// in a working office is tested in update-sh-resume.test.ts.
import { describe, it, expect } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import {
  buildFixture,
  bunModeInstaller,
  fx,
  pinnedRelease,
  progress,
  type Progress,
  progressAtCalls,
  signalStub,
  useUpdateFixture,
} from "./update-sh-fixture.ts";
import { boot, journalValue, trackWorld, update } from "./update-sh-boot.ts";

useUpdateFixture();

// The Bun switch is the first change of an update. The release's installer
// makes it, and keeps the record that the office reads at that moment.
const GATE = "[[ ${ISOMUX_BUN_ONLY:-} == 1 ]] || exit 0\n";
async function box(): Promise<void> {
  const installer = bunModeInstaller();
  expect(installer.split(GATE).length).toBe(2);
  await buildFixture({
    newFiles: pinnedRelease(
      {},
      installer.replace(
        GATE,
        () =>
          `${GATE}cp "@BASE@/status/progress.json" "@BASE@/first-change.json"\n`,
      ),
    ),
  });
  trackWorld({ newBun: "1.4.9" });
  signalStub("git");
}
const atFirstChange = (): Progress =>
  JSON.parse(readFileSync(join(fx.base, "first-change.json"), "utf8"));

// phase -> what each record that a command of the updater saw said. "none": the
// record has no such field.
function marks(from = 0): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const { progress: p } of progressAtCalls().slice(from)) {
    if (p.result !== "running") continue;
    const mark = "restartSafe" in p ? p.restartSafe : "none";
    const seen = (out[p.phase] ??= []);
    if (!seen.includes(mark)) seen.push(mark);
  }
  return out;
}

// The resume cannot be installed: the folder of its unit cannot be made.
function breakResumeSetup(): void {
  const file = join(fx.base, "no-folder");
  writeFileSync(file, "");
  fx.env.XDG_CONFIG_HOME = file;
}

describe("a restart of the server during an update", () => {
  it("is safe at each step of an update that the resume can end", async () => {
    await box();
    expect((await update()).code).toBe(0);
    expect(marks()).toEqual({
      fetch: [true],
      deps: [true],
      install: [true],
      build: [true],
      stop: [true],
      start: [true],
      finalize: [true],
    });
    expect(atFirstChange()).toMatchObject({ phase: "deps", restartSafe: true });
    // Nothing runs any more.
    expect(progress().result).toBe("ok");
    expect(progress()).not.toHaveProperty("restartSafe");
  });

  it("is not safe from the first change on when the resume cannot be installed", async () => {
    await box();
    breakResumeSetup();
    const r = await update();
    expect(r.code).toBe(0);
    expect(r.out).toContain("warning: could not install isomux-update-resume");
    const { fetch, deps: _before, ...later } = marks();
    expect(fetch).toEqual([true]);
    expect(atFirstChange()).toMatchObject({ phase: "deps", result: "running" });
    expect(atFirstChange()).not.toHaveProperty("restartSafe");
    expect(later).toEqual({
      install: ["none"],
      build: ["none"],
      stop: ["none"],
      start: ["none"],
      finalize: ["none"],
    });
  });

  it("on what a cut update left: only once this run has installed the resume", async () => {
    await box();
    breakResumeSetup();
    await update(["KILL|1|bun run build:ui*"]);
    expect(journalValue("phase")).toBe("mixed");
    const cut = progressAtCalls().length;
    fx.env.XDG_CONFIG_HOME = join(fx.base, "config");
    expect((await update(["KILL|1|git * fetch *"])).sent).toHaveLength(1);
    expect(progress()).toMatchObject({ phase: "fetch", result: "running" });
    expect(progress()).not.toHaveProperty("restartSafe");
    expect((await update()).code).toBe(0);
    expect(marks(cut)).toMatchObject({ install: [true], stop: [true] });
  });

  it("is safe while the resume ends the update", async () => {
    await box();
    await update(["KILL|1|systemctl --user stop isomux*"]);
    expect(journalValue("phase")).toBe("whole");
    const cut = progressAtCalls().length;
    expect((await boot())?.code).toBe(0);
    const seen = marks(cut);
    expect(Object.keys(seen)).toContain("start");
    for (const [phase, said] of Object.entries(seen))
      expect([phase, said]).toEqual([phase, [true]]);
  });
});
