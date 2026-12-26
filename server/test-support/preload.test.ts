// What the test preload does to the environment a test process starts with.
//
// It pins TZ to the zone the process starts in (task 6ad9d006). bun test starts
// with TZ unset, and a file that restored an unset TZ with `delete` moved every
// later file in the process to the system zone, so a formatter or a local date
// built by a later file disagreed with one cached before it.

import { expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { mintProcessMarker, PROCESS_MARKER_ENV } from "../process-guard.ts";

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

it("pins TZ, so a file that restores TZ keeps the process zone", () => {
  const before = zone();
  expect(process.env.TZ).toBe(before);

  const saved = process.env.TZ;
  process.env.TZ = before === "Asia/Tokyo" ? "Europe/Madrid" : "Asia/Tokyo";
  expect(zone()).not.toBe(before);
  if (saved === undefined) delete process.env.TZ;
  else process.env.TZ = saved;

  expect(zone()).toBe(before);
});

// A run from an agent's shell starts with that session's marker (task
// ad7b239f). A test that compares an environment built from process.env would
// be red there only, so the gate, which has no marker, would not show it.
it("drops the process marker of the agent session that started the run", () => {
  const dir = mkdtempSync(join(tmpdir(), "isomux-preload-"));
  try {
    const probe = join(dir, "marker.test.ts");
    // printenv gets no env, so it prints what the process was started with:
    // the marker was there.
    writeFileSync(
      probe,
      `import { expect, it } from "bun:test";
it("marker", () => {
  const name = ${JSON.stringify(PROCESS_MARKER_ENV)};
  const start = Bun.spawnSync(["printenv", name]).stdout.toString().trim();
  expect({ start, now: process.env[name] ?? null }).toEqual({
    start: process.env.PLANTED_MARKER!,
    now: null,
  });
});
`,
    );
    const marker = mintProcessMarker({
      office: "office1",
      kind: "session",
      owner: "agent-a",
    });
    // No env option: the child starts with this process's start environment,
    // without what the preload set, and runs the preload itself.
    const run = Bun.spawnSync(
      [
        "env",
        `${PROCESS_MARKER_ENV}=${marker}`,
        `PLANTED_MARKER=${marker}`,
        "bun",
        "test",
        probe,
      ],
      { cwd: join(import.meta.dir, "../.."), stdout: "pipe", stderr: "pipe" },
    );
    const text = `${run.stdout}${run.stderr}`;
    expect(run.exitCode, text).toBe(0);
    expect(text).toMatch(/^ 1 pass$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
