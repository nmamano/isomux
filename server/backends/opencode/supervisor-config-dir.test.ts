// The member's OpenCode config folder at a server start (task d07b1306): the
// start makes a missing one and hands it to OpenCode, which otherwise lists a
// folder of its own in the profile, and the check below Standard (access.ts)
// refuses that one.
import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { makeHealthOnlyBinary } from "../../test-support/opencode-fake-binary.ts";
import {
  alive,
  childEnvironment,
} from "../../test-support/opencode-server-process.ts";
import { makeSupervisor, root, stopSupervisors } from "./supervisor-fixture.ts";

afterEach(stopSupervisors);

// Well over the length of a test, so no idle stop runs in one.
const IDLE_MS = 60_000;

async function setup(place: (path: string) => string) {
  const path = await root();
  const { binary } = await makeHealthOnlyBinary(path);
  const dir = place(path);
  return {
    path,
    dir,
    // Each call is another office process on the same profile.
    supervisor: () =>
      makeSupervisor(
        path,
        { share: "disabled" },
        IDLE_MS,
        { OPENCODE_CONFIG_DIR: dir },
        binary,
      ),
  };
}

const inNewHome = (path: string) => join(path, "home", ".config", "opencode");
const loaded = async (pid: number) =>
  (await childEnvironment(pid)).get("OPENCODE_CONFIG_DIR");

// childEnvironment reads /proc.
describe.skipIf(process.platform !== "linux")(
  "the member's OpenCode config folder at a server start",
  () => {
    it("is made for its owner alone when it is missing, and handed to OpenCode", async () => {
      const { dir, supervisor } = await setup(inNewHome);
      const lease = await supervisor().acquire();
      expect(existsSync(dir)).toBe(true);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(await loaded(lease.pid)).toBe(dir);
      expect(lease.configDir).toBe(dir);
      lease.release();
    }, 20_000);

    // A member can keep the folder elsewhere and link it.
    it("is handed over by its own path when it is a link to a folder", async () => {
      const { path, dir, supervisor } = await setup((base) =>
        join(base, "config", "opencode"),
      );
      const real = join(path, "dotfiles");
      await mkdir(real);
      await mkdir(dirname(dir));
      await symlink(real, dir);
      const lease = await supervisor().acquire();
      expect(await loaded(lease.pid)).toBe(dir);
      lease.release();
    }, 20_000);

    // OpenCode 2.6.6 does not start with a folder it cannot make or use.
    const blocked: [string, (dir: string) => Promise<unknown>][] = [
      ["a parent that is no folder", (dir) => writeFile(dirname(dir), "mine")],
      [
        "a file at its path",
        async (dir) => {
          await mkdir(dirname(dir));
          await writeFile(dir, "mine");
        },
      ],
      [
        "a link to nothing at its path",
        async (dir) => {
          await mkdir(dirname(dir));
          await symlink(join(dirname(dir), "gone"), dir);
        },
      ],
    ];
    for (const [label, block] of blocked)
      it(`is left out, and the server starts, with ${label}`, async () => {
        const { dir, supervisor } = await setup((path) =>
          join(path, "config", "opencode"),
        );
        await block(dir);
        const lease = await supervisor().acquire();
        expect(alive(lease.pid)).toBe(true);
        expect(await loaded(lease.pid)).toBeUndefined();
        // The refusal below Standard names it.
        expect(lease.configDir).toBe(dir);
        lease.release();
      }, 20_000);

    it("stays removed while its server is adopted, and a server from before this record field is replaced", async () => {
      const { dir, supervisor } = await setup(inNewHome);
      const first = supervisor();
      const started = await first.acquire();
      expect(existsSync(dir)).toBe(true);
      await rm(dir, { recursive: true });
      const adopted = await supervisor().acquire();
      expect(adopted.pid).toBe(started.pid);
      expect(existsSync(dir)).toBe(false);
      expect(adopted.configDir).toBe(dir);

      const record = JSON.parse(
        await readFile(first.recordPath, "utf8"),
      ) as Record<string, unknown>;
      expect(record.userConfigDir).toBe(dir);
      delete record.userConfigDir;
      await writeFile(first.recordPath, `${JSON.stringify(record)}\n`);
      const replaced = await supervisor().acquire();
      expect(replaced.pid).not.toBe(started.pid);
      expect(alive(started.pid)).toBe(false);
      expect(await loaded(replaced.pid)).toBe(dir);
      for (const lease of [started, adopted, replaced]) lease.release();
    }, 20_000);

    it("does not stop a server under a turn when it can be made again, and a reload loads it", async () => {
      const { dir, supervisor } = await setup((path) =>
        join(path, "config", "opencode"),
      );
      await writeFile(dirname(dir), "mine");
      const own = supervisor();
      const long = await own.acquire();
      await long.beginTurn();
      const pid = long.pid;
      expect(await loaded(pid)).toBeUndefined();
      await rm(dirname(dir));
      // Its start runs the helper, which now could make the folder.
      const during = await own.acquire();
      await during.beginTurn();
      expect({ pid: during.pid, alive: alive(pid) }).toEqual({
        pid,
        alive: true,
      });
      during.endTurn();
      long.endTurn();
      expect(await own.requestReload()).toBe("reloaded");
      const after = await own.acquire();
      expect(after.pid).not.toBe(pid);
      expect(await loaded(after.pid)).toBe(dir);
      for (const lease of [long, during, after]) lease.release();
    }, 20_000);

    it("is the running server's folder on a lease while a changed one waits for a turn to end", async () => {
      const { path, dir, supervisor } = await setup(inNewHome);
      const own = supervisor();
      const lease = await own.acquire();
      await lease.beginTurn();
      const pid = lease.pid;
      const next = join(path, "next", "opencode");
      own.updateSettings({ OPENCODE_CONFIG_DIR: next }, "revision-next", []);
      // MUTANT: the folder of the saved launch env, which this server does
      // not load.
      expect(lease.configDir).toBe(dir);
      lease.endTurn();
      await own.waitUntilCurrent();
      const after = await own.acquire();
      expect(after.pid).not.toBe(pid);
      expect(await loaded(after.pid)).toBe(next);
      expect(after.configDir).toBe(next);
      lease.release();
      after.release();
    }, 20_000);
  },
);
