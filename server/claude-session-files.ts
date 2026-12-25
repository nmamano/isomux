// The files of one Claude session in a project folder: <id>.jsonl and the
// sibling <id>/ folder (tool results, subagents). No import with the owner
// lookup: the member runner's claude-cwd-move entry runs this as the member
// (server/member-move-receive.ts).
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { errMessage } from "../shared/errors.ts";
import { isSafeId, requireSafeId } from "./safe-id.ts";

export interface SessionFilesMove {
  ok: boolean;
  moved: boolean;
  error?: string;
}

// The project folder of `cwd` under a Claude config root.
export function claudeProjectDirIn(configDir: string, cwd: string): string {
  return join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9-]/g, "-"));
}

// The transcript of a session in its project folder. Throws for an id that is
// no safe file name.
export function claudeTranscriptPath(
  projectDir: string,
  sessionId: string,
): string {
  return join(projectDir, `${requireSafeId(sessionId)}.jsonl`);
}

// Rename the session's files from oldDir to newDir; a file already at the
// destination stays. `moved` says whether a rename happened (a caller
// reverses a partial move).
export function moveSessionFilesBetween(
  sessionId: string,
  oldDir: string,
  newDir: string,
): SessionFilesMove {
  if (!isSafeId(sessionId))
    return { ok: false, moved: false, error: "The session id is not valid" };
  if (oldDir === newDir || !existsSync(oldDir))
    return { ok: true, moved: false };
  const oldJsonl = claudeTranscriptPath(oldDir, sessionId);
  const newJsonl = claudeTranscriptPath(newDir, sessionId);
  const oldSib = join(oldDir, sessionId);
  const newSib = join(newDir, sessionId);
  const moveJsonl = existsSync(oldJsonl) && !existsSync(newJsonl);
  const moveSib = existsSync(oldSib) && !existsSync(newSib);
  if (!moveJsonl && !moveSib) return { ok: true, moved: false };
  mkdirSync(newDir, { recursive: true });
  let moved = false;
  if (moveJsonl) {
    try {
      renameSync(oldJsonl, newJsonl);
      moved = true;
    } catch (err) {
      console.error(
        `[cwd-change] Failed to move ${oldJsonl} -> ${newJsonl}:`,
        err,
      );
      return { ok: false, moved, error: errMessage(err) };
    }
  }
  if (moveSib) {
    try {
      renameSync(oldSib, newSib);
      moved = true;
    } catch (err) {
      console.error(`[cwd-change] Failed to move ${oldSib} -> ${newSib}:`, err);
      return { ok: false, moved, error: errMessage(err) };
    }
  }
  return { ok: true, moved };
}
