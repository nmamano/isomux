// A backup run refused for free space opens a card in each owner's Inbox
// (task ba85a430): an office page from "backups" that rings nobody, one per
// owner, none for a plain member. A refused tick again keeps one card each;
// a successful run closes every card, also one of a member who is no longer
// an owner. Seam: the real server's boot wiring, driven by the scheduler's
// tick with fake free-space and disk sizes.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { formatBytes } from "../../shared/i18n/number.ts";
import { ringsNobody } from "../asks.ts";
import {
  DEFAULT_BACKUP_SETTINGS,
  saveBackupSettings,
  setBackupSpaceNotice,
  tickOnceForTest,
  type BackupDeps,
} from "../backup.ts";
import * as managers from "../office-managers.ts";
import { getUserByName, updateUserById } from "../users.ts";
import { startTestServer, type TestServer } from "./harness.ts";

let server: TestServer | null = null;
let scratch: string | null = null;
let savedEnv: string | undefined;

beforeEach(() => {
  // An agent shell passes the office's backup folder down: never back up
  // into it.
  savedEnv = process.env.ISOMUX_BACKUP_DIR;
  delete process.env.ISOMUX_BACKUP_DIR;
});

afterEach(async () => {
  setBackupSpaceNotice(null);
  saveBackupSettings({ ...DEFAULT_BACKUP_SETTINGS }, { envDir: undefined });
  if (savedEnv === undefined) delete process.env.ISOMUX_BACKUP_DIR;
  else process.env.ISOMUX_BACKUP_DIR = savedEnv;
  await server?.stop();
  server = null;
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = null;
});

function deps(availableBytes: number): BackupDeps {
  return {
    now: () => Date.now(),
    availableBytes: () => availableBytes,
    diskBytes: () => 0,
  };
}

// The open backup cards, as [member id, the ask].
function cards() {
  return managers
    .askStore!.listAll()
    .filter((e) => e.office?.feature === "backups")
    .map((e) => [e.memberUserId, e] as const)
    .sort(([a], [b]) => String(a).localeCompare(String(b)));
}

describe("the backup space card", () => {
  it("opens one card per owner that rings nobody, keeps it on a second refusal, and a successful run closes every one", async () => {
    server = await startTestServer();
    const srv = server;
    const nil = getUserByName((await srv.seedOwner("Nil")).username)!.id;
    // Kim stays a plain member: no card.
    await srv.seedMember("Kim");
    const pat = getUserByName((await srv.seedMember("Pat")).username)!.id;
    expect(updateUserById(pat, { role: "owner" })).toBeTruthy();

    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "backup-space-page-"));
    const backupDir = path.join(scratch, "backups");
    fs.mkdirSync(backupDir);
    expect(
      saveBackupSettings(
        { intervalHours: 24, retention: 1, dir: backupDir },
        { envDir: undefined },
      ).ok,
    ).toBe(true);

    // Under the 256 MiB floor: refused whatever the copy.
    const available = 123_456_789;
    await tickOnceForTest(deps(available));
    const first = cards();
    expect(first.map(([id]) => id)).toEqual([nil, pat].sort());
    for (const [, ask] of first) {
      expect(ask.agentId).toBe("");
      expect(ringsNobody(ask)).toBe(true);
      expect(ask.prompt).toContain(formatBytes("en", available)!);
    }
    // Enabling: nothing was written.
    expect(
      fs.readdirSync(backupDir).filter((n) => n.startsWith("isomux-")),
    ).toEqual([]);

    await tickOnceForTest(deps(available));
    expect(cards().map(([, ask]) => ask.id)).toEqual(
      first.map(([, ask]) => ask.id),
    );

    // Pat is no longer an owner; the success still closes that card.
    expect(updateUserById(pat, { role: "member" })).toBeTruthy();
    await tickOnceForTest(deps(1e12));
    // Enabling: the run made a copy.
    expect(
      fs.readdirSync(backupDir).filter((n) => n.startsWith("isomux-")).length,
    ).toBe(1);
    expect(cards()).toHaveLength(0);
  }, 30_000);
});
