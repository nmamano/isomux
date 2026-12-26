// The agent's folder and the second try after a failed turn
// (agent-manager.ts recoverQueueAfterFailedTurn). When no session can start
// in the folder, the same start fails again a moment later: there is no
// second try, and what waits goes with the next message. The turn's chat then
// has one line that names the folder.
import {
  msg,
  type LogMessage,
  type LogText,
} from "../shared/i18n/log-message.ts";
import { folderStopsStart } from "./agent-folder.ts";
import type { CwdProblem } from "./cwd-utils.ts";
import type { ManagedAgent } from "./internal-types.ts";
import { memberFolderHint } from "./member-folder-hint.ts";
import { afterStopTurns } from "./restart-wake.ts";

// The chat line of a folder that cannot start a session.
export function cwdInvalidText(problem: CwdProblem): LogMessage {
  const path = problem.path;
  switch (problem.kind) {
    case "missing":
      return msg("systemEntries.cwdInvalid.missing", { path });
    case "not_directory":
      return msg("systemEntries.cwdInvalid.notDirectory", { path });
    case "inaccessible":
      return msg("systemEntries.cwdInvalid.inaccessible", {
        path,
        message: problem.message ?? "",
      });
  }
}

const FOLDER_KEY =
  /^systemEntries\.(cwdInvalid\.|claudeExit\.cwdMissing$|memberFolder(Unreachable|OfficeOnly)$)/;

// True when a chat line names the folder as the cause, also as a message
// inside another one (a failed start's reason).
export function namesFolderProblem(text: LogText): boolean {
  const walk = (value: unknown): boolean => {
    if (typeof value !== "object" || value === null) return false;
    const { key } = value as { key?: unknown };
    if (typeof key === "string" && FOLDER_KEY.test(key)) return true;
    return Object.values(value).some(walk);
  };
  return walk(text);
}

// Whether the folder stops the second try after the turn that just failed,
// with the line the chat still needs for it (null: the turn has one). Null
// when another turn or conversation began meanwhile: its own failure
// schedules its own recovery. An answer about a folder or a manager that
// changed meanwhile is asked for again. The caller goes on in the event loop
// turn in which a server stop has shown (afterStopTurns).
export async function folderAfterFailedTurn(
  managed: ManagedAgent,
): Promise<{ problem: CwdProblem | null; line: LogMessage | null } | null> {
  const flags = managed.turnFlags;
  for (;;) {
    const { cwd, userId } = managed.info;
    const problem = await folderStopsStart(cwd, userId);
    let line: LogMessage | null = null;
    if (problem) {
      await flags.folderCheck;
      if (!flags.folderTold)
        line = (await memberFolderHint(cwd, userId)) ?? cwdInvalidText(problem);
    }
    await new Promise<void>((resolve) => afterStopTurns(resolve));
    if (managed.turnFlags !== flags) return null;
    if (managed.info.cwd === cwd && managed.info.userId === userId)
      return { problem, line: flags.folderTold ? null : line };
  }
}
