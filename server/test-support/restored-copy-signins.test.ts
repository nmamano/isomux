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
import * as path from "node:path";
import { mintApiToken, revokeApiToken } from "../api-tokens.ts";
import { startAppSession, validateAppSession } from "../app-auth.ts";
import { appRegistrationGeneration, appRegistry } from "../app-registry.ts";
import { logoutBySessionHash } from "../auth.ts";
import { STATE_ROOT } from "../config.ts";
import {
  endSignInsOfRestoredCopy,
  RESTORED_MARKER_FILE,
} from "../restored-copy.ts";
import { getUserByName } from "../users.ts";
import { anAgentToken, registerApp } from "./app-host-test-kit.ts";
import {
  backupCopy,
  restoreFromCopy,
  type BackupCopy,
} from "./restored-copy-fixture.ts";
import { startTestServer, type TestServer } from "./harness.ts";

let server: TestServer | null = null;
let copy: BackupCopy | null = null;

afterEach(async () => {
  await server?.stop();
  server = null;
  copy?.remove();
  copy = null;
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

  copy = await backupCopy();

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
  restoreFromCopy(copy.root);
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
