// The free-space reserve of a backup run and its refusal notice (task
// ba85a430). The reserve every go/no-go check keeps is 5% of the backup
// disk, from minHeadroomBytes up to 8 times it; the space guards during the
// copy keep minHeadroomBytes. A pre-run refusal tells the notice listener on
// every refused tick, and a successful run clears it. Seams:
// runBackupOnceForTest and tickOnceForTest with fake availableBytes and
// diskBytes. The office's page is pinned on the real
// server (test-support/backup-space-page.test.ts).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  BackupSpaceRefusal,
  DEFAULT_BACKUP_SETTINGS,
  getBackupStatus,
  runBackupOnceForTest,
  saveBackupSettings,
  setBackupSpaceNotice,
  tickOnceForTest,
  type BackupDeps,
} from "./backup.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "backup-space-"));
  roots.push(root);
  const state = path.join(root, ".isomux");
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, "state.txt"), "state");
  return { root, state, backupDir: path.join(root, "backups") };
}
type Fixture = ReturnType<typeof fixture>;

const MIN = 1000;

function config(f: Fixture) {
  return {
    backupDir: f.backupDir,
    stateRootParent: f.root,
    stateRootName: ".isomux",
    retention: 7,
    minHeadroomBytes: MIN,
  };
}

function deps(extra: Partial<BackupDeps> = {}): BackupDeps {
  let t = Date.UTC(2026, 7, 13, 12) - 1000;
  return {
    now: () => (t += 1000),
    availableBytes: () => 1e12,
    diskBytes: () => 0,
    ...extra,
  };
}

function copies(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => /^isomux-\d{4}-\d{2}-\d{2}/.test(n));
}

// The refusal of a run with no free space on a disk of `disk` bytes.
async function refusal(f: Fixture, disk: number): Promise<BackupSpaceRefusal> {
  const err = await runBackupOnceForTest(
    config(f),
    deps({ availableBytes: () => 0, diskBytes: () => disk }),
  ).then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof BackupSpaceRefusal))
    throw new Error(`expected a BackupSpaceRefusal, got ${String(err)}`);
  return err;
}

describe("the check before a run", () => {
  test("keeps the reserve of the backup disk: it grows with the disk, up to 8 times the floor", async () => {
    const f = fixture();
    const seen: string[] = [];
    const smallDisk = await refusal(f, 0);
    // 5% of 100 kB: 5000.
    const midDisk = await runBackupOnceForTest(
      config(f),
      deps({
        availableBytes: () => 0,
        diskBytes: (dir) => {
          seen.push(dir);
          return 100_000;
        },
      }),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    const bigDisk = await refusal(f, 1e12);
    expect(midDisk).toBeInstanceOf(BackupSpaceRefusal);
    expect({
      mid: (midDisk as BackupSpaceRefusal).required - smallDisk.required,
      big: bigDisk.required - smallDisk.required,
      // The disk measured is the backup folder's.
      dirs: [...new Set(seen)],
    }).toEqual({ mid: 5000 - MIN, big: 8 * MIN - MIN, dirs: [f.backupDir] });
    // A refusal writes nothing.
    expect(copies(f.backupDir)).toEqual([]);
  });

  test("refuses one byte under copy + reserve and runs at exactly that", async () => {
    const f = fixture();
    const disk = () => 100_000;
    const { required } = await refusal(f, 100_000);
    const under = await runBackupOnceForTest(
      config(f),
      deps({ availableBytes: () => required - 1, diskBytes: disk }),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(under).toBeInstanceOf(BackupSpaceRefusal);
    expect({
      available: (under as BackupSpaceRefusal).available,
      required: (under as BackupSpaceRefusal).required,
    }).toEqual({ available: required - 1, required });
    const name = await runBackupOnceForTest(
      config(f),
      deps({ availableBytes: () => required, diskBytes: disk }),
    );
    expect(copies(f.backupDir)).toEqual([name]);
  });

  test("a quarter of a big copy wins over the reserve: the larger of the two, not their sum", async () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.state, "big.bin"), Buffer.alloc(1_000_000));
    const smallDisk = await refusal(f, 0);
    const bigDisk = await refusal(f, 1e12);
    // Enabling: a quarter of the copy is over the largest reserve.
    expect(smallDisk.required).toBeGreaterThan(1_250_000);
    expect(bigDisk.required).toBe(smallDisk.required);
  });
});

describe("the space guard during the copy", () => {
  test("keeps the floor, not the reserve: a run that passed the check is not stopped by other writers taking part of the reserve", async () => {
    const f = fixture();
    for (let i = 0; i < 10; i++)
      fs.writeFileSync(path.join(f.state, `f${i}.bin`), "x".repeat(2000));
    let checks = 0;
    // The reserve is 8 x MIN on this disk; free space falls to 5 x MIN after
    // the check before the run.
    const name = await runBackupOnceForTest(
      config(f),
      deps({
        availableBytes: () => (++checks === 1 ? 1e12 : 5 * MIN),
        diskBytes: () => 1e12,
      }),
    );
    // Enabling: the guard was asked during the copy.
    expect(checks).toBeGreaterThan(1);
    expect(copies(f.backupDir)).toEqual([name]);
  });
});

// The scheduler's tick, as the timer runs it.
describe("the refusal notice", () => {
  let savedEnv: string | undefined;
  beforeEach(() => {
    savedEnv = process.env.ISOMUX_BACKUP_DIR;
    delete process.env.ISOMUX_BACKUP_DIR;
  });
  afterEach(() => {
    setBackupSpaceNotice(null);
    saveBackupSettings({ ...DEFAULT_BACKUP_SETTINGS }, { envDir: undefined });
    if (savedEnv === undefined) delete process.env.ISOMUX_BACKUP_DIR;
    else process.env.ISOMUX_BACKUP_DIR = savedEnv;
  });

  // The real clock: the status judges the newest copy's age by it.
  const tickDeps = (extra: Partial<BackupDeps> = {}) =>
    deps({ now: () => Date.now(), ...extra });

  function settings(f: Fixture) {
    fs.mkdirSync(f.backupDir);
    const saved = saveBackupSettings(
      { intervalHours: 24, retention: 1, dir: f.backupDir },
      { envDir: undefined },
    );
    expect(saved.ok).toBe(true);
  }

  type Event = ["refused", number, number] | ["cleared"];
  function listen(
    over: { refused?: () => void; cleared?: () => void } = {},
  ): Event[] {
    const events: Event[] = [];
    setBackupSpaceNotice({
      refused: (available, required) => {
        events.push(["refused", available, required]);
        over.refused?.();
      },
      cleared: () => {
        events.push(["cleared"]);
        over.cleared?.();
      },
    });
    return events;
  }

  test("tells each refused tick with its sizes, and a successful run clears it", async () => {
    const f = fixture();
    settings(f);
    const events = listen();
    const refused = tickDeps({ availableBytes: () => 12_345 });
    await tickOnceForTest(refused);
    await tickOnceForTest(refused);
    expect(copies(f.backupDir)).toEqual([]);
    expect(events.map((e) => e[0])).toEqual(["refused", "refused"]);
    for (const e of events) {
      expect(e[1]).toBe(12_345);
      expect(e[2]).toBeGreaterThan(12_345);
    }
    expect(getBackupStatus().lastBackupError).not.toBeNull();

    await tickOnceForTest(tickDeps());
    expect(copies(f.backupDir)).toHaveLength(1);
    expect(events.map((e) => e[0])).toEqual(["refused", "refused", "cleared"]);
  }, 20_000);

  test("a run that fails for another reason tells nobody", async () => {
    const f = fixture();
    settings(f);
    const events = listen();
    await tickOnceForTest(
      tickDeps({
        copyFile: async () => {
          throw new Error("disk error");
        },
      }),
    );
    // Enabling: the run failed.
    expect([copies(f.backupDir), getBackupStatus().lastBackupOk]).toEqual([
      [],
      false,
    ]);
    expect(events).toEqual([]);
  }, 20_000);

  test("a listener that throws does not end the tick or change the run's result", async () => {
    const f = fixture();
    settings(f);
    const events = listen({
      refused: () => {
        throw new Error("refused listener");
      },
      cleared: () => {
        throw new Error("cleared listener");
      },
    });
    await tickOnceForTest(tickDeps({ availableBytes: () => 0 }));
    // The refusal is still the run's result.
    expect(getBackupStatus().lastBackupError).not.toBeNull();
    await tickOnceForTest(tickDeps());
    const status = getBackupStatus();
    expect({
      events: events.map((e) => e[0]),
      copies: copies(f.backupDir).length,
      ok: status.lastBackupOk,
      error: status.lastBackupError,
    }).toEqual({
      events: ["refused", "cleared"],
      copies: 1,
      ok: true,
      error: null,
    });
  }, 20_000);
});
