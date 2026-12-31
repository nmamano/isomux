// The OpenCode profiles of a removed member: the sign-ins go at the removal
// and the conversations stay; the delete for good takes the profiles, once
// nothing of another member needs them, and a boot finishes one that stopped.
// The office's side is in test-support/removed-member-opencode.test.ts.
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { openCodeDatabasePath } from "./backends/opencode/profile-paths.ts";
import { findOpenCodeSessionProfile } from "./backends/opencode/session-transfer.ts";
import { openCodeSupervisorForEnvironment } from "./backends/opencode/supervisor.ts";
import { STATE_ROOT } from "./config.ts";
import { MemberClosedError, beginMemberRemoval } from "./member-removal.ts";
import {
  completeProfileKeyMove,
  profileKeyForOwner,
  readProfileKeyState,
  type ProfileKeyMove,
  type ProfileKeyState,
} from "./opencode-profile-keys.ts";
import {
  beginOpenCodeProfilePurge,
  finishOpenCodeProfilePurges,
  purgeOpenCodeProfiles,
  signOutOpenCodeProfiles,
  type RemovedProfilesDeps,
} from "./opencode-removed-profiles.ts";
import {
  appendLog,
  stampSessionEngineConfig,
  stampSessionManagers,
} from "./persistence.ts";
import {
  contentOf,
  conversation,
  plantedFiles,
  plantedKey,
} from "./test-support/opencode-sign-ins-db.ts";
import {
  dataOf,
  profileDirsOf,
  profileLevels,
  removeSignedInProfiles,
  removeSignedInTemplate,
  SIGNED_IN_FILES,
  signedInProfiles,
} from "./test-support/opencode-signed-in-profile.ts";
import { removeStateDir } from "./test-support/temp-state.ts";

const KEYS_FILE = join(STATE_ROOT, "opencode", "profile-keys.json");
const MIA = "0a11ce01";
const REX = "0b0bca02";
const LEGACY = "legacy-shared";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
  removeSignedInProfiles();
  removeStateDir(KEYS_FILE);
});
afterAll(removeSignedInTemplate);

function keysFile(state: Partial<ProfileKeyState> = {}): void {
  mkdirSync(dirname(KEYS_FILE), { recursive: true });
  writeFileSync(
    KEYS_FILE,
    JSON.stringify({ pins: {}, pendingMoves: [], ...state }),
  );
}

const move = (
  userId: string,
  fromKey: string,
  toKey: string,
): ProfileKeyMove => ({
  agentId: `agent-${userId}`,
  sessionId: "ses_move",
  fromKey,
  toKey,
  userId,
});

const there = (key: string) => profileDirsOf(key).map((dir) => existsSync(dir));

function office(overrides: Partial<RemovedProfilesDeps> = {}) {
  const stopped: string[][] = [];
  const lines: string[] = [];
  const deps: RemovedProfilesDeps = {
    stopServers: async (keys) => void stopped.push(keys),
    signOutLimitMs: 20_000,
    log: (line) => void lines.push(line),
    ...overrides,
  };
  return { deps, stopped, lines };
}

const stopFails = {
  stopServers: () => Promise.reject(new Error("it still runs")),
};

async function purge(userId: string, deps: RemovedProfilesDeps) {
  beginOpenCodeProfilePurge(userId, deps);
  await purgeOpenCodeProfiles(userId, deps);
}

// A session of `agentId` that the office lists, with the manager stamp.
function listedSession(
  agentId: string,
  sessionId: string,
  manager: string | null,
): void {
  cleanup.push(() => removeStateDir(join(STATE_ROOT, "logs", agentId)));
  appendLog(agentId, sessionId, {
    id: crypto.randomUUID(),
    agentId,
    timestamp: Date.now(),
    kind: "user_message",
    content: "hello",
  });
  stampSessionEngineConfig(agentId, sessionId, {
    agentType: "opencode",
    modelFamily: "gate/gate-model",
    effort: "medium",
    permissionMode: "default",
    codexSandbox: undefined,
  });
  if (manager)
    stampSessionManagers(agentId, [sessionId], {
      userId: manager,
      name: manager,
    });
}

describe("the sign-out at the removal", () => {
  it("deletes the sign-ins at both levels once the servers stopped, and keeps the conversations and every other profile", async () => {
    keysFile();
    const mine = signedInProfiles(`member:${MIA}`, "ses_mia");
    const others = [
      ...signedInProfiles(`member:${REX}`),
      ...signedInProfiles("unowned"),
    ];
    let atStop: number[] = [];
    const stopped: string[][] = [];
    const { deps, lines } = office({
      stopServers: async (keys) => {
        stopped.push(keys);
        await Bun.sleep(50);
        atStop = mine.map((dir) => plantedFiles(dir).length);
      },
    });

    await signOutOpenCodeProfiles(MIA, deps);

    expect(stopped).toEqual([profileLevels(`member:${MIA}`)]);
    expect(atStop).toEqual([SIGNED_IN_FILES, SIGNED_IN_FILES]);
    expect(lines).toEqual([]);
    for (const dir of mine) {
      expect(plantedFiles(dir)).toEqual([]);
      expect(contentOf(openCodeDatabasePath(dir, "v1"))).toEqual(
        conversation("hello"),
      );
      // A move out of the profile needs the mark.
      expect(existsSync(`${openCodeDatabasePath(dir, "v2")}.ready`)).toBe(true);
    }
    for (const dir of others)
      expect(plantedFiles(dir)).toHaveLength(SIGNED_IN_FILES);
    // The heir's resume of a passed agent's session still finds it.
    expect(
      mine.includes(findOpenCodeSessionProfile("ses_mia", LEGACY) ?? ""),
    ).toBe(true);
  });

  it("leaves a profile that another owner's pin names, and cleans one that only a pending move names", async () => {
    keysFile({ pins: { [MIA]: LEGACY, [REX]: LEGACY } });
    const dirs = signedInProfiles(LEGACY);
    const { deps, stopped } = office();
    await signOutOpenCodeProfiles(MIA, deps);
    expect(stopped).toEqual([]);
    for (const dir of dirs)
      expect(plantedFiles(dir)).toHaveLength(SIGNED_IN_FILES);

    keysFile({
      pins: { [MIA]: LEGACY },
      pendingMoves: [move(REX, LEGACY, `member:${REX}`)],
    });
    await signOutOpenCodeProfiles(MIA, deps);
    for (const dir of dirs) expect(plantedFiles(dir)).toEqual([]);
  });

  it("a broken database keeps nothing else from the clean, and names its profile in the log", async () => {
    keysFile();
    const [broken, whole] = signedInProfiles(`member:${MIA}`);
    writeFileSync(openCodeDatabasePath(broken, "v2"), plantedKey("broken"));
    const { deps, lines } = office();

    await signOutOpenCodeProfiles(MIA, deps);

    expect(plantedFiles(broken)).toEqual(["data/opencode/opencode-v2.db"]);
    expect(plantedFiles(whole)).toEqual([]);
    expect(lines.join("\n")).toContain(broken);
    expect(lines.join("\n")).not.toContain(whole);
    expect(lines.join("\n")).not.toContain("PLANTED");
  });

  it.each([
    ["fails", stopFails.stopServers],
    ["never ends", () => new Promise<void>(() => {})],
  ])(
    "a server stop that %s is logged, and the sign-ins go, but not the record that finds the server",
    async (_name, stopServers) => {
      keysFile();
      const dirs = signedInProfiles(`member:${MIA}`);
      for (const dir of dirs) writeFileSync(join(dir, "server.lock"), "{}");
      const { deps, lines } = office({ stopServers, signOutLimitMs: 4_000 });

      await signOutOpenCodeProfiles(MIA, deps);

      for (const dir of dirs) {
        expect(plantedFiles(dir)).toEqual([]);
        expect(existsSync(join(dir, "server.lock"))).toBe(true);
      }
      expect(lines.length).toBeGreaterThan(0);
    },
  );

  // A delete with a reader open succeeds, and its values stay in the -wal.
  it("logs a profile whose -wal another process keeps, within the time limit", async () => {
    keysFile();
    const [held, free] = signedInProfiles(`member:${MIA}`);
    const path = openCodeDatabasePath(held, "v2");
    const writer = new Database(path);
    writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
    writer
      .query("INSERT INTO credential VALUES ('d', ?)")
      .run(plantedKey("wal"));
    const reader = new Database(path, { readonly: true });
    cleanup.push(() => {
      reader.close();
      writer.close();
    });
    reader.exec("BEGIN");
    reader.query("SELECT count(*) FROM credential").get();
    const { deps, lines } = office({ signOutLimitMs: 2_500 });

    const start = performance.now();
    await signOutOpenCodeProfiles(MIA, deps);

    expect(performance.now() - start).toBeLessThan(4_000);
    // What the case rests on: the sign-in is still on the disk.
    expect(plantedFiles(held)).toContain("data/opencode/opencode-v2.db-wal");
    expect(plantedFiles(free)).toEqual([]);
    expect(lines.join("\n")).toContain(held);
  });

  it("follows no link out of the profile", async () => {
    keysFile();
    const [fileLink, folderLink] = signedInProfiles(`member:${MIA}`);
    const outside = mkdtempSync(join(tmpdir(), "opencode-outside-"));
    cleanup.push(() => removeStateDir(outside));
    const database = join(outside, "opencode-v2.db");
    renameSync(openCodeDatabasePath(fileLink, "v2"), database);
    symlinkSync(database, openCodeDatabasePath(fileLink, "v2"));
    const folder = join(outside, "data");
    renameSync(dataOf(folderLink), folder);
    symlinkSync(folder, dataOf(folderLink));
    const before = plantedFiles(outside).sort();
    expect(before).toHaveLength(SIGNED_IN_FILES);

    await signOutOpenCodeProfiles(MIA, office().deps);

    expect(plantedFiles(outside).sort()).toEqual(before);
    // The rest of each profile is clean, so the sign-out did run.
    expect(plantedFiles(fileLink)).toEqual([]);
    expect(existsSync(join(folderLink, "opencode.json"))).toBe(false);
  });
});

describe("the delete for good", () => {
  it("deletes both profiles once the servers stopped, with the member's pin and record, and nothing of another owner", async () => {
    const other = move(REX, "legacy-other", `member:${REX}`);
    keysFile({
      pins: { [MIA]: LEGACY, [REX]: "legacy-rex" },
      pendingMoves: [other],
    });
    signedInProfiles(LEGACY);
    signedInProfiles("legacy-rex");
    let atStop: boolean[] = [];
    const { deps } = office({
      stopServers: async (keys) => {
        expect(keys).toEqual(profileLevels(LEGACY));
        await Bun.sleep(50);
        atStop = there(LEGACY);
      },
    });

    await purge(MIA, deps);

    expect(atStop).toEqual([true, true]);
    expect(there(LEGACY)).toEqual([false, false]);
    expect(there("legacy-rex")).toEqual([true, true]);
    const state = readProfileKeyState();
    expect(state?.pins).toEqual({ [REX]: "legacy-rex" });
    expect(state?.pendingMoves).toEqual([other]);
    expect(state?.purges ?? []).toEqual([]);
  });

  it("deletes nothing while a server still runs, and the next boot finishes it with the member's own key", async () => {
    keysFile({ pins: { [MIA]: LEGACY } });
    signedInProfiles(LEGACY);
    const { deps, lines } = office(stopFails);
    await purge(MIA, deps);
    expect(there(LEGACY)).toEqual([true, true]);
    expect(lines.length).toBeGreaterThan(0);

    const boot = office();
    await finishOpenCodeProfilePurges([REX], boot.deps);
    expect(boot.stopped).toEqual([profileLevels(LEGACY)]);
    expect(there(LEGACY)).toEqual([false, false]);
    expect(readProfileKeyState()?.pins).toEqual({});

    // Done: the boot after it has nothing to do.
    const next = office();
    await finishOpenCodeProfilePurges([REX], next.deps);
    expect(next.stopped).toEqual([]);
  });

  // A boot that runs the move would start a server in the deleted profile.
  it("drops the member's own pending moves before it waits for anything, and only theirs", async () => {
    const other = move(REX, "legacy-other", `member:${REX}`);
    keysFile({
      pendingMoves: [move(MIA, "legacy-other", `member:${MIA}`), other],
    });
    beginOpenCodeProfilePurge(MIA, office().deps);
    // A crash here and then a restore must not lose the move.
    expect(readProfileKeyState()?.pendingMoves).toHaveLength(2);
    const done = purgeOpenCodeProfiles(MIA, office().deps);
    expect(readProfileKeyState()?.pendingMoves).toEqual([other]);
    await done;
  });

  it("keeps a profile that another owner's pin names, and ends", async () => {
    keysFile({ pins: { [MIA]: LEGACY, [REX]: LEGACY } });
    signedInProfiles(LEGACY);
    await purge(MIA, office().deps);
    expect(there(LEGACY)).toEqual([true, true]);
    expect(readProfileKeyState()?.pins).toEqual({ [REX]: LEGACY });
    expect(readProfileKeyState()?.purges ?? []).toEqual([]);
  });

  it("waits while another member's session has to move out, and a later boot deletes the profile", async () => {
    const waiting = move(REX, LEGACY, `member:${REX}`);
    keysFile({ pins: { [MIA]: LEGACY }, pendingMoves: [waiting] });
    signedInProfiles(LEGACY);
    await purge(MIA, office().deps);
    expect(there(LEGACY)).toEqual([true, true]);
    expect(readProfileKeyState()?.pendingMoves).toEqual([waiting]);

    // The end of the move keeps the record of the purge.
    completeProfileKeyMove(waiting);
    await finishOpenCodeProfilePurges([REX], office().deps);
    expect(there(LEGACY)).toEqual([false, false]);
  });

  // The key update moved only each agent's last session out of a shared
  // profile. A resume brings an older one back from there.
  it.each([
    ["another member's", REX],
    ["an unstamped", null],
  ])(
    "keeps a shared legacy profile that holds %s older session, without the sign-ins",
    async (_name, manager) => {
      keysFile({ pins: { [MIA]: LEGACY } });
      const dirs = signedInProfiles(LEGACY, "ses_older");
      listedSession("agent-rex-1", "ses_older", manager);

      await purge(MIA, office().deps);

      expect(findOpenCodeSessionProfile("ses_older", `member:${REX}`)).not.toBe(
        null,
      );
      for (const dir of dirs) expect(plantedFiles(dir)).toEqual([]);
      expect(readProfileKeyState()?.pins).toEqual({});
      expect(readProfileKeyState()?.purges ?? []).toEqual([]);
    },
  );

  // Too many open files, say: what the office cannot list is not absent.
  it.each([
    ["the logs folder", join(STATE_ROOT, "logs")],
    ["an agent's folder", join(STATE_ROOT, "logs", "agent-rex-1")],
    [
      "an agent's session map",
      join(STATE_ROOT, "logs", "agent-rex-1", "sessions.json"),
    ],
  ])(
    "keeps a shared legacy profile while %s does not read, and a later boot decides",
    async (_name, folder) => {
      keysFile({ pins: { [MIA]: LEGACY } });
      signedInProfiles(LEGACY, "ses_older");
      listedSession("agent-rex-1", "ses_older", REX);
      chmodSync(folder, 0);
      cleanup.push(() => chmodSync(folder, 0o700));
      const { deps, lines } = office();

      await purge(MIA, deps);

      expect(there(LEGACY)).toEqual([true, true]);
      expect(readProfileKeyState()?.purges).toHaveLength(1);
      expect(lines.length).toBeGreaterThan(0);

      chmodSync(folder, 0o700);
      await finishOpenCodeProfilePurges([REX], office().deps);
      expect(there(LEGACY)).toEqual([true, true]);
      expect(readProfileKeyState()?.purges ?? []).toEqual([]);
    },
  );

  it("a legacy profile goes when it holds only the member's sessions, also when another member has one elsewhere", async () => {
    keysFile({ pins: { [MIA]: LEGACY } });
    signedInProfiles(LEGACY, "ses_mia");
    // The heir has Mia's agent now: its session has her stamp.
    listedSession("agent-passed-1", "ses_mia", MIA);
    listedSession("agent-rex-1", "ses_elsewhere", REX);
    await purge(MIA, office().deps);
    expect(there(LEGACY)).toEqual([false, false]);
  });
});

describe("the key file at the delete for good", () => {
  // The key update plans only while the file is absent, also after a boot
  // where it failed: a file made here would lose every owner's profile.
  it("makes no file where there is none, and deletes the member's own profiles", async () => {
    signedInProfiles(`member:${MIA}`);
    await purge(MIA, office().deps);
    expect(there(`member:${MIA}`)).toEqual([false, false]);
    expect(existsSync(KEYS_FILE)).toBe(false);
  });

  it("deletes nothing and does not throw when the file does not read", async () => {
    keysFile();
    writeFileSync(KEYS_FILE, "{ not json");
    signedInProfiles(`member:${MIA}`);
    const { deps, lines } = office();
    await purge(MIA, deps);
    await finishOpenCodeProfilePurges([], deps);
    await signOutOpenCodeProfiles(MIA, deps);
    expect(there(`member:${MIA}`)).toEqual([true, true]);
    expect(readFileSync(KEYS_FILE, "utf8")).toBe("{ not json");
    expect(lines.length).toBeGreaterThan(0);
  });
});

describe("the boot", () => {
  it("drops the record of a member who is back, and keeps their profile and pin", async () => {
    keysFile({ pins: { [MIA]: LEGACY } });
    signedInProfiles(LEGACY);
    beginOpenCodeProfilePurge(MIA, office().deps);
    expect(readProfileKeyState()?.purges).toEqual([
      { userId: MIA, key: LEGACY },
    ]);

    await finishOpenCodeProfilePurges([MIA], office().deps);

    expect(there(LEGACY)).toEqual([true, true]);
    expect(profileKeyForOwner(MIA)).toBe(LEGACY);
    expect(readProfileKeyState()?.purges ?? []).toEqual([]);
  });

  // An agent of a member who was deleted before their agents passed to an
  // owner still runs in the profile of that member's pin.
  it("leaves the profile of a pin whose owner is no member, when no purge is recorded", async () => {
    keysFile({
      pins: { [REX]: LEGACY },
      purges: [{ userId: MIA, key: `member:${MIA}` }],
    });
    signedInProfiles(LEGACY);
    signedInProfiles(`member:${MIA}`);
    await finishOpenCodeProfilePurges([], office().deps);
    // The recorded one went, so the boot did its work.
    expect(there(`member:${MIA}`)).toEqual([false, false]);
    expect(there(LEGACY)).toEqual([true, true]);
    expect(profileKeyForOwner(REX)).toBe(LEGACY);
  });
});

// A request from before the removal can still ask for the member's server.
describe("a new server for a closed member", () => {
  it("is refused at both levels until the removal fails; the one that runs, another member's and a shared one are not", async () => {
    keysFile({ pins: { [MIA]: "gate-mia" } });
    const ask = (key: string) => openCodeSupervisorForEnvironment(key, {});
    const [standard, limited] = profileLevels("gate-mia");
    const running = ask(standard);
    const begun = beginMemberRemoval(MIA, REX);
    if (!begun.ok) throw new Error("the removal did not begin");
    cleanup.push(() => begun.removal.end());

    expect(ask(standard)).toBe(running);
    expect(() => ask(limited)).toThrow(MemberClosedError);
    // A stop that failed leaves the closed one behind: it opens no more.
    await running.close();
    expect(() => ask(standard)).toThrow(MemberClosedError);
    expect(ask(`member:${REX}`).isClosed).toBe(false);
    keysFile({ pins: { [MIA]: "gate-mia", [REX]: "gate-mia" } });
    expect(ask(limited).isClosed).toBe(false);

    keysFile({ pins: { [MIA]: "gate-mia-2" } });
    expect(() => ask("gate-mia-2")).toThrow(MemberClosedError);
    begun.removal.end();
    expect(ask("gate-mia-2").isClosed).toBe(false);
    keysFile({ pins: { [MIA]: "gate-mia" } });
    expect(ask(standard)).toBe(running);
    expect(running.isClosed).toBe(false);
  });
});
