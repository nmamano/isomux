// Task 1c450da4: a restore of a backup copy brings back the copy's sign-ins.
// Here a member signs out and a token is revoked after the copy; the office
// is then restored from the copy with cp -a (internal-docs/backup-restore.md)
// and boots. The first boot's step (endSignInsOfRestoredCopy, which the real
// boot runs before startServer; see restored-copy-boot.test.ts) must leave
// no old sign-in working: not the ended ones, and not the ones still live at
// the restore.

import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { mintApiToken, revokeApiToken } from "../api-tokens.ts";
import { startAppSession, validateAppSession } from "../app-auth.ts";
import { appRegistrationGeneration, appRegistry } from "../app-registry.ts";
import { logoutBySessionHash } from "../auth.ts";
import { runBackupOnceForTest } from "../backup.ts";
import { STATE_ROOT } from "../config.ts";
import { OFFICE_DATABASE } from "../audit-store.ts";
import {
  endSignInsOfRestoredCopy,
  RESTORED_MARKER_FILE,
} from "../restored-copy.ts";
import { getUserByName } from "../users.ts";
import { anAgentToken, registerApp } from "./app-host-test-kit.ts";
import { startTestServer, type TestServer } from "./harness.ts";

let server: TestServer | null = null;
let backupDir = "";

afterEach(async () => {
  await server?.stop();
  server = null;
  if (backupDir) fs.rmSync(backupDir, { recursive: true, force: true });
  backupDir = "";
});

const sha256 = (raw: string) => createHash("sha256").update(raw).digest("hex");

async function status(
  srv: TestServer,
  username: string,
  auth: { session?: string; bearer?: string },
): Promise<number> {
  const res = await srv.http(`/api/users/${encodeURIComponent(username)}`, {
    rawSessionId: auth.session,
    headers: auth.bearer ? { Authorization: `Bearer ${auth.bearer}` } : {},
  });
  await res.body?.cancel();
  return res.status;
}

// The runbook's restore, with the office stopped: the state root's entries
// replaced by the copy's. The office database stays: this process holds it
// open, and no sign-in lives in it.
function restoreFromCopy(copy: string): void {
  const keep = new Set(["", "-wal", "-shm"].map((e) => OFFICE_DATABASE + e));
  for (const name of fs.readdirSync(STATE_ROOT))
    if (!keep.has(name))
      fs.rmSync(path.join(STATE_ROOT, name), { recursive: true, force: true });
  const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), "restored-unpack-"));
  try {
    const cp = Bun.spawnSync(["cp", "-a", copy, unpacked], { stderr: "pipe" });
    expect(cp.stderr.toString()).toBe("");
    expect(cp.exitCode).toBe(0);
    const root = path.join(unpacked, path.basename(copy));
    for (const name of fs.readdirSync(root))
      if (!keep.has(name))
        fs.renameSync(path.join(root, name), path.join(STATE_ROOT, name));
  } finally {
    fs.rmSync(unpacked, { recursive: true, force: true });
  }
}

test("after a cp -a restore and its first boot, no sign-in from the copy works: session cookies, an API token and an app session", async () => {
  let srv = await startTestServer();
  server = srv;
  const owner = await srv.seedOwner("Morgan");
  const member = await srv.seedMember("Bea");
  const ownerId = getUserByName(owner.username)!.id;
  const token = await mintApiToken({
    userId: ownerId,
    name: "Script",
    expiresInDays: null,
  });
  // An app session needs a registered app: the boot drops a row that names
  // none.
  await registerApp(srv, await anAgentToken(srv), "board");
  const record = appRegistry.get("board")!;
  const APP = {
    label: record.hostLabel,
    hostGen: record.hostGen,
    registrationGen: appRegistrationGeneration(record),
    createdAt: record.createdAt,
  };
  const app = startAppSession({
    label: APP.label,
    hostGen: APP.hostGen,
    registrationGen: APP.registrationGen,
    appCreatedAt: APP.createdAt,
    officeSessionHash: sha256(member.rawSessionId),
    absoluteExpiresAt: Date.now() + 24 * 60 * 60 * 1000,
  });
  expect(app).not.toBeNull();
  const signIns = async (s: TestServer) => ({
    owner: await status(s, owner.username, { session: owner.rawSessionId }),
    member: await status(s, member.username, { session: member.rawSessionId }),
    token: await status(s, owner.username, { bearer: token.token }),
    app: validateAppSession(app!.token, APP) !== null,
  });
  // The enabling condition: every one of them works before the copy.
  expect(await signIns(srv)).toEqual({
    owner: 200,
    member: 200,
    token: 200,
    app: true,
  });

  backupDir = fs.mkdtempSync(path.join(os.tmpdir(), "restored-backups-"));
  const name = await runBackupOnceForTest(
    {
      backupDir,
      stateRootParent: path.dirname(STATE_ROOT),
      stateRootName: path.basename(STATE_ROOT),
      retention: 7,
      minHeadroomBytes: 10,
    },
    { now: () => Date.now(), availableBytes: () => 1e12, diskBytes: () => 0 },
  );

  // Ended after the copy: the member signs out, the token is revoked.
  expect(await logoutBySessionHash(sha256(member.rawSessionId))).toBe("ok");
  expect(await revokeApiToken(ownerId, token.apiToken.id)).toBe(true);
  expect(await signIns(srv)).toEqual({
    owner: 200,
    member: 401,
    token: 401,
    app: false,
  });

  await srv.stop();
  restoreFromCopy(path.join(backupDir, name, path.basename(STATE_ROOT)));
  expect(fs.existsSync(path.join(STATE_ROOT, RESTORED_MARKER_FILE))).toBe(true);
  // The first boot of the restored root.
  expect(endSignInsOfRestoredCopy(STATE_ROOT, new Date())).not.toBeNull();
  srv = await srv.restart();
  server = srv;

  expect(await signIns(srv)).toEqual({
    owner: 401,
    member: 401,
    token: 401,
    app: false,
  });
  // The office itself is back: the members are in the restored copy.
  expect(getUserByName(member.username)).not.toBeNull();
}, 30_000);
