// The OpenCode profiles of a removed member, at both access levels: their
// sign-ins go at the removal, the profiles with the conversations at the
// delete for good (task b82f202c). Office profiles only: a member with their
// own OS user cannot be removed, and the switch back moves their profiles
// here.

import { existsSync, readdirSync, type Dirent } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { errCode, errMessage } from "../shared/errors.ts";
import { officeAgentHost } from "./agent-host.ts";
import { openCodeProfileKey } from "./backends/opencode/access.ts";
import { openCodeProfilePaths } from "./backends/opencode/profile-paths.ts";
import { openCodeSessionStateOnHost } from "./backends/opencode/session-transfer.ts";
import { stopOpenCodeServers } from "./backends/opencode/supervisor.ts";
import { runStep } from "./opencode-backup-clean.ts";
import {
  dropPendingMovesOf,
  endProfilePurge,
  otherUsesOfKey,
  ownProfileKey,
  profileKeyForOwner,
  profilePurges,
  recordProfilePurge,
} from "./opencode-profile-keys.ts";
import { agentLogDir, LOGS_DIR } from "./persistence/base.ts";
import { readSessionsMap } from "./persistence.ts";
import { isSafeId } from "./safe-id.ts";
import { AGENT_ROOT } from "./split/roots.ts";
import { sessionIdOfTranscript } from "./transcript-files.ts";

export interface RemovedProfilesDeps {
  // Stops the servers of these environment keys; rejects when one still runs.
  stopServers: (environmentKeys: string[]) => Promise<void>;
  // The most time a sign-out takes, in all. The stop gets half of it.
  signOutLimitMs: number;
  log: (line: string) => void;
}

export const OPENCODE_SIGN_OUT_LIMIT_MS = 30_000;

export const removedProfilesDeps: RemovedProfilesDeps = {
  stopServers: stopOpenCodeServers,
  signOutLimitMs: OPENCODE_SIGN_OUT_LIMIT_MS,
  log: (line) => console.error(line),
};

const CHILD = fileURLToPath(
  new URL("./opencode-sign-out-child.ts", import.meta.url),
);

// The keys of the member's two profiles: from standard on, and below it.
const levelsOf = (key: string) => [key, openCodeProfileKey(key, "chat")];

// In the office's agent space, also when a record of an OS user is left.
const officeProfileDir = (key: string) =>
  join(
    AGENT_ROOT,
    "opencode",
    "profiles",
    basename(openCodeProfilePaths(key).profileDir),
  );

// The removal: the member's servers stop, and the sign-ins in their profiles
// are deleted. The conversations stay. Never rejects: a failure is logged.
export async function signOutOpenCodeProfiles(
  userId: string,
  deps: RemovedProfilesDeps = removedProfilesDeps,
): Promise<void> {
  try {
    const deadline = performance.now() + deps.signOutLimitMs;
    const key = profileKeyForOwner(userId);
    // The sign-ins there are the other owner's.
    if (otherUsesOfKey(key, userId).pin) return;
    try {
      await within(deps.stopServers(levelsOf(key)), deps.signOutLimitMs / 2);
    } catch (error) {
      deps.log(
        `[opencode] ${userId}: a server of a removed member was not stopped: ${errMessage(error)}`,
      );
    }
    await deleteSignIns(userId, key, deadline - performance.now(), deps);
  } catch (error) {
    deps.log(
      `[opencode] ${userId}: a removed member was not signed out: ${errMessage(error)}`,
    );
  }
}

async function deleteSignIns(
  userId: string,
  key: string,
  limitMs: number,
  deps: RemovedProfilesDeps,
): Promise<void> {
  await Promise.all(
    levelsOf(key)
      .map(officeProfileDir)
      .filter((dir) => existsSync(dir))
      .map((dir) =>
        runStep([process.execPath, CHILD, dir], limitMs).catch(
          (error: unknown) =>
            deps.log(
              `[opencode] ${userId}: sign-ins of a removed member can stay in ${dir} until the delete for good: ${errMessage(error)}`,
            ),
        ),
      ),
  );
}

// Rejects at the limit; the work goes on.
async function within(work: Promise<void>, limitMs: number): Promise<void> {
  const { promise, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(
    () => reject(new Error(`it took over ${limitMs / 1000} s`)),
    limitMs,
  );
  try {
    await Promise.race([work, promise]);
  } finally {
    clearTimeout(timer);
  }
}

// Before the member leaves Removed members: records the purge, so a later
// boot finishes one that stopped. Never throws.
export function beginOpenCodeProfilePurge(
  userId: string,
  deps: RemovedProfilesDeps = removedProfilesDeps,
): void {
  try {
    if (!recordProfilePurge(userId))
      deps.log(
        `[opencode] ${userId}: no profile key file, so a delete of their profiles that stops is not tried again`,
      );
  } catch (error) {
    deps.log(
      `[opencode] ${userId}: the delete of their profiles was not recorded: ${errMessage(error)}`,
    );
  }
}

// The delete for good. Its first step, the drop of the member's pending
// moves, runs before it returns. Never rejects: a failure is logged, and the
// next boot tries again.
export async function purgeOpenCodeProfiles(
  userId: string,
  deps: RemovedProfilesDeps = removedProfilesDeps,
): Promise<void> {
  try {
    dropPendingMovesOf(userId);
    const key =
      profilePurges().find((purge) => purge.userId === userId)?.key ??
      profileKeyForOwner(userId);
    const others = otherUsesOfKey(key, userId);
    if (others.pin) return endProfilePurge(userId);
    // A session of another member still has to move out: at a later boot.
    if (others.pendingMove) return;
    await deps.stopServers(levelsOf(key));
    const dirs = levelsOf(key).map(officeProfileDir);
    if (
      key !== ownProfileKey(userId) &&
      (await holdsOtherSession(dirs, userId))
    ) {
      await deleteSignIns(userId, key, deps.signOutLimitMs, deps);
      endProfilePurge(userId);
      deps.log(
        `[opencode] ${userId}: ${dirs[0]} stays: it holds conversations of other members`,
      );
      return;
    }
    const { fs } = officeAgentHost();
    await Promise.all(dirs.map((dir) => fs.rm(dir, { recursive: true })));
    endProfilePurge(userId);
  } catch (error) {
    deps.log(
      `[opencode] ${userId}: the profiles of a deleted member were not deleted: ${errMessage(error)}`,
    );
  }
}

// Whether a profile that members shared before the profile keys
// (opencode-profile-keys.ts) holds a session that the office lists and that
// did not run under this member: a resume brings it back from here. The
// removal stamped each session of the member's agents with them, so one with
// no stamp is another's. Reads the disk, not the live agents: the boot asks
// before they are restored. Throws when anything does not read: the delete
// cannot be undone, so it waits for a boot that can tell.
async function holdsOtherSession(
  profileDirs: string[],
  userId: string,
): Promise<boolean> {
  for (const agent of entriesOf(LOGS_DIR)) {
    if (!agent.isDirectory() || !isSafeId(agent.name)) continue;
    const stored = storedSessions(agent.name);
    const ids = new Set(Object.keys(stored));
    for (const file of entriesOf(agentLogDir(agent.name))) {
      const transcript = sessionIdOfTranscript(file.name);
      if (transcript) ids.add(transcript.sessionId);
    }
    for (const sessionId of ids) {
      const { agentType, manager } = stored[sessionId] ?? {};
      if (agentType === "claude" || agentType === "codex") continue;
      if (manager?.userId === userId) continue;
      for (const dir of profileDirs)
        if ((await openCodeSessionStateOnHost(dir, sessionId)) !== "missing")
          return true;
    }
    await Bun.sleep(0);
  }
  return false;
}

// Not listAllAgentIdsOnDisk and listAgentSessions, which answer [] for a
// folder that does not read.
function entriesOf(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (errCode(error) === "ENOENT") return [];
    throw error;
  }
}

// A damaged map is {}: its sessions then have no stamp. One that cannot be
// read now throws.
function storedSessions(agentId: string): ReturnType<typeof readSessionsMap> {
  try {
    return readSessionsMap(agentId);
  } catch (error) {
    if (errCode(error) !== undefined) throw error;
    return {};
  }
}

// Boot: finishes the recorded purges. `keepIds`: the live and the removed
// members; a record of one of them goes, and nothing else of theirs. All
// start at once: the pending moves run next.
export async function finishOpenCodeProfilePurges(
  keepIds: Iterable<string>,
  deps: RemovedProfilesDeps = removedProfilesDeps,
): Promise<void> {
  try {
    const keep = new Set(keepIds);
    const purges = profilePurges();
    for (const { userId } of purges)
      if (keep.has(userId)) endProfilePurge(userId, { keepPin: true });
    await Promise.all(
      purges
        .filter(({ userId }) => !keep.has(userId))
        .map(({ userId }) => purgeOpenCodeProfiles(userId, deps)),
    );
  } catch (error) {
    deps.log(
      `[opencode] the deletes of OpenCode profiles were not finished: ${errMessage(error)}`,
    );
  }
}
