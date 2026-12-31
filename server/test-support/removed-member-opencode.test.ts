// A removed member's OpenCode profiles, through the office: a removal deletes
// the sign-ins, a restore brings the conversations back, and Delete now, the
// 30 days or a boot deletes the profiles. The rules of one profile are in
// server/opencode-removed-profiles.test.ts.
import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { openCodeSupervisorForEnvironment } from "../backends/opencode/supervisor.ts";
import { STATE_ROOT } from "../config.ts";
import {
  profileKeyForOwner,
  readProfileKeyState,
} from "../opencode-profile-keys.ts";
import * as persistence from "../persistence.ts";
import {
  REMOVED_MEMBER_RETENTION_MS,
  archiveRemovedMember,
  getRemovedMember,
} from "../removed-members.ts";
import { deleteUserById, getUserByName, listUsers } from "../users.ts";
import { startTestServer, type TestServer } from "./harness.ts";
import {
  profileDirsOf,
  removeSignedInProfiles,
  removeSignedInTemplate,
  SIGNED_IN_FILES,
  signedInProfiles,
} from "./opencode-signed-in-profile.ts";
import { plantedFiles } from "./opencode-sign-ins-db.ts";
import { removeStateDir } from "./temp-state.ts";

let server: TestServer | null = null;
const restores: (() => void)[] = [];
afterEach(async () => {
  try {
    await server?.stop();
  } finally {
    server = null;
    for (const restore of restores.splice(0)) restore();
    removeSignedInProfiles();
    // For the next file in this process: it can make a Mia too, or need an
    // office with no profile keys.
    for (const user of listUsers()) deleteUserById(user.id);
    removeStateDir(join(STATE_ROOT, "opencode"));
  }
});
afterAll(removeSignedInTemplate);

// How many files of each of the member's profiles hold a sign-in; null for a
// profile that is gone.
const signIns = (userId: string) =>
  profileDirsOf(profileKeyForOwner(userId)).map((dir) =>
    existsSync(dir) ? plantedFiles(dir).length : null,
  );
const SIGNED_IN = [SIGNED_IN_FILES, SIGNED_IN_FILES];
const SIGNED_OUT = [0, 0];
const GONE = [null, null];

async function waitFor(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline && !done()) await Bun.sleep(10);
}

// Reads no file while it waits: the office deletes them meanwhile.
async function expectGone(userId: string): Promise<void> {
  const dirs = profileDirsOf(profileKeyForOwner(userId));
  await waitFor(() => !dirs.some((dir) => existsSync(dir)));
  expect(signIns(userId)).toEqual(GONE);
}

// Morgan owns the office; Mia is a member. Both are signed in to OpenCode.
async function office() {
  const srv = (server = await startTestServer());
  const owner = await srv.seedOwner("Morgan");
  await srv.seedMember("Mia");
  const mia = getUserByName("Mia")!;
  const morganId = getUserByName("Morgan")!.id;
  for (const id of [mia.id, morganId]) signedInProfiles(profileKeyForOwner(id));
  const call = async (method: string, path: string, body?: unknown) =>
    (
      await srv.http(path, {
        method,
        rawSessionId: owner.rawSessionId,
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    ).status;
  return { srv, call, mia, morganId };
}

function archived(
  user: Parameters<typeof archiveRemovedMember>[0]["user"],
  ageMs: number,
): void {
  archiveRemovedMember(
    {
      user,
      removedAt: Date.now() - ageMs,
      removedBy: "Morgan",
      heirId: null,
      heirName: null,
      passed: {
        agentIds: [],
        killedAgentIds: [],
        cronjobIds: [],
        webhookIds: [],
      },
    },
    { secrets: [], mcpServers: [] },
  );
}

describe("a removed member's OpenCode profiles", () => {
  it("are signed out with their server stopped when the removal answers, and a restore brings the conversations only", async () => {
    const { call, mia, morganId } = await office();
    const ask = () =>
      openCodeSupervisorForEnvironment(profileKeyForOwner(mia.id), {});
    const running = ask();

    expect(await call("DELETE", "/api/users/Mia")).toBe(204);
    expect(signIns(mia.id)).toEqual(SIGNED_OUT);
    expect(running.isClosed).toBe(true);
    expect(signIns(morganId)).toEqual(SIGNED_IN);

    expect(
      await call("POST", `/api/removed-members/${mia.id}/restore`, {}),
    ).toBe(200);
    expect(signIns(mia.id)).toEqual(SIGNED_OUT);
    // Their agents run there again.
    expect(ask().isClosed).toBe(false);
  });

  it("go at Delete now, and the heir's stay", async () => {
    const { call, mia, morganId } = await office();
    expect(await call("DELETE", "/api/users/Mia")).toBe(204);
    expect(await call("DELETE", `/api/removed-members/${mia.id}`)).toBe(204);
    await expectGone(mia.id);
    expect(signIns(morganId)).toEqual(SIGNED_IN);
  });

  // The disk is full, or the office stops, between the two writes.
  it("stay when Delete now fails and leaves the member restorable, also after a restart", async () => {
    const { srv, call, mia } = await office();
    expect(await call("DELETE", "/api/users/Mia")).toBe(204);
    const real = persistence.atomicWriteFileSync;
    const index = join(STATE_ROOT, "removed-members.json");
    const spy = spyOn(persistence, "atomicWriteFileSync").mockImplementation(
      (path, data, mode) => {
        if (path === index) throw new Error("simulated write failure");
        return real(path, data, mode);
      },
    );
    restores.push(() => spy.mockRestore());
    expect(await call("DELETE", `/api/removed-members/${mia.id}`)).toBe(500);
    spy.mockRestore();
    // What the case rests on: the purge was recorded, and Mia is still there.
    expect(readProfileKeyState()?.purges).toHaveLength(1);
    expect(getRemovedMember(mia.id)?.user.id).toBe(mia.id);

    server = await srv.restart();
    await waitFor(() => !readProfileKeyState()?.purges?.length);
    expect(readProfileKeyState()?.purges ?? []).toEqual([]);
    expect(signIns(mia.id)).toEqual(SIGNED_OUT);
  });

  it("stay as they are at Delete now of an entry whose member is live again", async () => {
    const { call, mia } = await office();
    archived(mia, 0);
    expect(await call("DELETE", `/api/removed-members/${mia.id}`)).toBe(204);
    expect(getRemovedMember(mia.id)).toBeNull();
    expect(readProfileKeyState()?.purges ?? []).toEqual([]);
    expect(signIns(mia.id)).toEqual(SIGNED_IN);
  });

  it("go at the boot after 30 days, for each expired member, and not for a younger or a live one", async () => {
    const { srv, mia } = await office();
    const [old, older, young] = ["abcdef01", "abcdef02", "abcdef03"];
    for (const [id, ageMs] of [
      [old, REMOVED_MEMBER_RETENTION_MS],
      [older, 2 * REMOVED_MEMBER_RETENTION_MS],
      [young, REMOVED_MEMBER_RETENTION_MS / 2],
    ] as const) {
      archived({ ...mia, id, name: id }, ageMs);
      signedInProfiles(profileKeyForOwner(id));
    }

    server = await srv.restart();
    await expectGone(old);
    await expectGone(older);
    expect(signIns(young)).toEqual(SIGNED_IN);
    expect(signIns(mia.id)).toEqual(SIGNED_IN);
  });
});
