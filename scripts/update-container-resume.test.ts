// scripts/update.sh on a container install: a power cut, a stop signal or a
// failure at a step of an update, and what ends it (task 16627d00). The machine
// is scripts/update-container-boot.ts. Each cut asserts the journal's phase, so
// a cut that missed its step fails.
import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  LATER,
  Machine,
  NEW,
  OLD,
  removeMachines,
} from "./update-container-boot.ts";

setDefaultTimeout(60_000);
afterAll(removeMachines);

// The old release as it was: every file, the records and the image.
function expectOld(m: Machine): void {
  expect(m.serves()).toBe(OLD);
  expect(m.changed()).toEqual([]);
  expect(m.images()).toContain(OLD);
  expect(m.result().result).toBe("failed");
  expectEnded(m);
}
function expectNew(m: Machine, tag = NEW): void {
  expect(m.serves()).toBe(tag);
  expect(m.record("release")).toBe(tag);
  expect(m.record("revision")).toBe(m.commits[tag]!);
  expect(m.images()).toContain(tag);
  expect(m.images()).not.toContain(OLD);
  expect(m.previousRelease()).toBe(OLD);
  expect(m.result().result).toBe("ok");
  expectEnded(m);
}
// Nothing is left to do, and the office never ran parts of two releases.
function expectEnded(m: Machine): void {
  expect(m.phase()).toBeNull();
  // The copy, and the stage of a run that was cut, hold the office's settings.
  expect(existsSync(m.copy)).toBe(false);
  expect(readdirSync(m.status).filter((f) => f.startsWith("release."))).toEqual(
    [],
  );
  for (const start of m.starts())
    expect(["refused", OLD, NEW, LATER]).toContain(start);
}

describe("a container update", () => {
  it.concurrent(
    "replaces every file that names the release, and the image",
    async () => {
      const m = new Machine();
      expect((await m.update()).code).toBe(0);
      expectNew(m);
      expect(m.starts()).toEqual([OLD, NEW]);
      // The next update starts from it.
      expect((await m.update(undefined, LATER)).code).toBe(0);
      expect(m.serves()).toBe(LATER);
      expect(m.previousRelease()).toBe(NEW);
    },
  );

  it.concurrent("to a release that does not answer goes back", async () => {
    const m = new Machine();
    m.breaks(NEW);
    m.lacks("usr/local/sbin/isomux-rescue");
    expect((await m.update()).code).not.toBe(0);
    expect(m.starts()).toEqual([OLD, NEW, OLD]);
    expectOld(m);
  });

  for (const how of ["fail", "term"] as const)
    it.concurrent(
      `goes back on a ${how === "fail" ? "failure" : "stop signal"} while its files are put in place`,
      async () => {
        const m = new Machine();
        const r = await m.update({ at: "install -m 600 */office.env", how });
        expect(r.held).toBe(true);
        expect(r.code).not.toBe(0);
        expect(m.starts()).toEqual([OLD, OLD]);
        expectOld(m);
      },
    );

  // A cut would leave the office down for good: nothing would end the update.
  it.concurrent(
    "changes nothing when the resume cannot be installed",
    async () => {
      const m = new Machine();
      const r = await m.update({
        at: "systemctl enable --quiet isomux-update-resume*",
        how: "fail",
      });
      expect(r.held).toBe(true);
      expect(r.code).not.toBe(0);
      expect(m.starts()).toEqual([OLD]);
      expect(m.phase()).toBeNull();
      expect(m.changed()).toEqual([]);
      expect(m.result().result).toBe("failed");
    },
  );

  // Only the update unit has an OnFailure=, not a run in a shell.
  it.concurrent(
    "starts the resume when a record of the landed release cannot be written",
    async () => {
      const m = new Machine();
      const r = await m.update({
        at: "mv * */isomux-container/revision",
        how: "fail",
      });
      expect(r.held).toBe(true);
      expect(r.code).not.toBe(0);
      expect(m.phase()).toBe("landed");
      expect(m.result().result).toBe("failed");
      expect(m.calls()).toContain(
        "systemctl start --no-block isomux-update-resume.service",
      );
      expect((await m.resume())?.code).toBe(0);
      expectNew(m);
    },
  );

  // The page that Caddy shows and the office's own screen read it from the
  // record (scripts/update-sh-restart-safe.test.ts has a server's install).
  it.concurrent(
    "says that a restart of the server is safe, before the stop and in it",
    async () => {
      const m = new Machine();
      // The updater publishes only into root's folder.
      const dir = m.at("run/isomux-update");
      writeFileSync(
        m.at("bin/stat"),
        `#!/usr/bin/env bash\n[[ "$*" != "-c %u ${dir}" ]] || { echo 0; exit; }\nexec /usr/bin/stat "$@"\n`,
        { mode: 0o755 },
      );
      for (const [at, phase, journal] of [
        ["docker pull *", "image", null],
        ["systemctl stop isomux-container", "stop", "deps"],
      ] as const) {
        expect((await m.update({ at })).held).toBe(true);
        expect(m.phase()).toBe(journal);
        expect(
          JSON.parse(readFileSync(join(dir, "progress.json"), "utf8")),
        ).toMatchObject({ phase, result: "running", restartSafe: true });
      }
    },
  );
});

// [the step, the call the cut comes at, the phase the disk then has, the
// release that runs after the boot].
const CUTS: [string, string, string | null, string][] = [
  ["the journal", "sync */.update-journal.*", null, OLD],
  ["the stop", "systemctl stop isomux-container", "deps", OLD],
  ["the settings", "install -m 600 */office.env", "mixed", OLD],
  ["the updater's own tools", "mv -f */isomux-rescue", "mixed", OLD],
  ["the start", "systemctl start isomux-container", "whole", NEW],
  ["the version check", "docker compose * exec *", "whole", NEW],
  ["the records", "mv * */isomux-container/revision", "landed", NEW],
  ["the removal of the old image", "docker image rm *", "landed", NEW],
];

describe("a power cut in a container update, then one boot", () => {
  for (const [step, at, phase, lands] of CUTS)
    it.concurrent(
      `at ${step}: the ${lands === NEW ? "new" : "old"} release runs`,
      async () => {
        const m = new Machine();
        expect((await m.update({ at })).held).toBe(true);
        expect(m.phase()).toBe(phase);
        const r = await m.boot();
        if (phase === null) {
          // Nothing was changed, so nothing resumes.
          expect(r).toBeNull();
          expect(m.serves()).toBe(OLD);
          expect(m.changed()).toEqual([]);
          return;
        }
        expect(r?.code).toBe(0);
        if (lands === NEW) expectNew(m);
        else expectOld(m);
      },
    );

  // [the step, the call and which one, the phase].
  for (const [step, at, nth, phase] of [
    ["the new release's start", "systemctl start isomux-container", 1, "whole"],
    ["the files of the way back", "mv -fT * */office.env", 1, "back"],
    [
      "the old release's start",
      "systemctl start isomux-container",
      2,
      "restored",
    ],
  ] as const)
    it.concurrent(
      `at ${step}, when the new release does not answer: the old release runs`,
      async () => {
        const m = new Machine();
        m.breaks(NEW);
        expect((await m.update({ at, nth })).held).toBe(true);
        expect(m.phase()).toBe(phase);
        expect((await m.boot())?.code).toBe(0);
        expectOld(m);
      },
    );

  it.concurrent(
    "and a second cut in the way back: the next boot goes on",
    async () => {
      const m = new Machine();
      await m.update({ at: "mv -f */isomux-rescue" });
      expect((await m.boot({ at: "mv -fT * */office.env" }))?.held).toBe(true);
      expect(m.phase()).toBe("back");
      expect((await m.boot())?.code).toBe(0);
      expectOld(m);
    },
  );

  it.concurrent(
    "with the office's service disabled: it stays down, and lands once it is enabled",
    async () => {
      const m = new Machine();
      await m.update({ at: "systemctl start isomux-container" });
      m.enabled(false);
      expect((await m.boot())?.code).toBe(0);
      expect(m.serves()).toBeNull();
      expect(m.phase()).toBe("whole");
      m.enabled(true);
      // A new update starts the resume and changes nothing itself.
      expect((await m.update(undefined, LATER)).code).not.toBe(0);
      expect(m.calls()).toContain(
        "systemctl start --no-block isomux-update-resume.service",
      );
      expect((await m.resume())?.code).toBe(0);
      expectNew(m);
    },
  );

  // The old release is whole on the disk, so a fixed release can replace it.
  it.concurrent(
    "when the old release does not answer either: an update to a later release lands",
    async () => {
      const m = new Machine();
      m.breaks(OLD, NEW);
      expect((await m.update()).code).not.toBe(0);
      expect((await m.resume())?.code).not.toBe(0);
      expect(m.phase()).toBe("restored");
      expect((await m.update(undefined, LATER)).code).toBe(0);
      expectNew(m, LATER);
    },
  );

  // Its way back would find no copy, and take every file for a new one.
  it.concurrent(
    "and a failure in that update before its journal: it changes nothing",
    async () => {
      const m = new Machine();
      m.breaks(OLD, NEW);
      await m.update();
      const starts = m.starts();
      const r = await m.update(
        { at: "mv -T * */container-previous", how: "fail" },
        LATER,
      );
      expect(r.held).toBe(true);
      expect(r.code).not.toBe(0);
      expect(m.changed()).toEqual([]);
      expect(m.starts()).toEqual(starts);
      expect(m.result().result).toBe("failed");
    },
  );

  // That update's own copy is not there yet, and the older journal still is.
  it.concurrent(
    "and a cut in that update before its journal: the old release starts again",
    async () => {
      const m = new Machine();
      m.breaks(OLD, NEW);
      await m.update();
      const cut = await m.update({ at: "mv -T * */container-previous" }, LATER);
      expect(cut.held).toBe(true);
      expect(m.phase()).toBe("restored");
      m.breaks(NEW);
      expect((await m.boot())?.code).toBe(0);
      expect(m.serves()).toBe(OLD);
      expect(m.changed()).toEqual([]);
      expect(m.phase()).toBeNull();
      // It keeps no later update out.
      expect((await m.update(undefined, LATER)).code).toBe(0);
      expectNew(m, LATER);
    },
  );
});
