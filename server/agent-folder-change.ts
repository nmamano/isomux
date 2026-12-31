// The folder of an agent that may not keep its own (office-folder-rule.ts), and
// the folder a killed agent comes back in. createAgentManager
// (server/agent-manager.ts) wires it.
import { homedir } from "node:os";
import { errMessage } from "../shared/errors.ts";
import { msg, type LogText } from "../shared/i18n/log-message.ts";
import type { OfficeState } from "../shared/office-state.ts";
import type { AgentInfo } from "../shared/types.ts";
import {
  agentCwdProblem,
  memberFolderHost,
  resolveAgentCwd,
} from "./agent-folder.ts";
import {
  claudeSessionFileExistsOnHost,
  moveClaudeSessionFileOnHost,
  validateCwd,
} from "./cwd-utils.ts";
import { buildEnvForUserId } from "./env-loader.ts";
import type { AgentEvent, ManagedAgent } from "./internal-types.ts";
import type { TakenFolder } from "./office-folder-rule.ts";
import {
  getSessionCwd,
  listAgentSessions,
  persistSessionCwd,
  type AgentHistoryEntry,
} from "./persistence.ts";
import type { SettingsNoticeArm } from "./settings-notice.ts";

type SessionEnv = { [key: string]: string | undefined } | undefined;

interface SessionFilesEnv {
  env: SessionEnv;
}

export interface AgentFolderChangeDeps {
  agents: Map<string, ManagedAgent>;
  officeState: OfficeState;
  emit: (event: AgentEvent) => void;
  addLogEntry: (agentId: string, kind: "system", content: LogText) => void;
  buildSessionEnv: (managed: ManagedAgent) => SessionEnv;
  restoreEngineSession: (
    agentId: string,
    managed: ManagedAgent,
    sessionId: string,
    cwd: string,
    env: SessionEnv,
  ) => Promise<void>;
  armSettingsNotice: (
    managed: ManagedAgent,
    changes: SettingsNoticeArm["changes"],
    by: string,
    restarts: boolean,
  ) => void;
  // newConversation, with a handoff for a new folder.
  startInFolder: (agentId: string, from: string, to: string) => Promise<void>;
}

export function createAgentFolderChange(deps: AgentFolderChangeDeps) {
  const {
    agents,
    officeState,
    emit,
    addLogEntry,
    buildSessionEnv,
    restoreEngineSession,
    armSettingsNotice,
    startInFolder,
  } = deps;

  // The agent may not keep its folder (office-folder-rule.ts): it works in
  // `to` from this step on, before the first await. Its conversation follows,
  // or a new one starts there; the old folder never comes back. Only for an
  // agent that a host move or a switch holds, with nothing running.
  async function leaveFolder(
    agentId: string,
    to: string,
    why: TakenFolder,
  ): Promise<void> {
    const managed = agents.get(agentId);
    if (!managed) return;
    const from = managed.info.cwd;
    // Read before the change: it finds the conversation by the agent's folder.
    let env: SessionFilesEnv | null = null;
    try {
      env = { env: sessionFilesEnv(managed) };
    } catch (err) {
      console.error(
        `[office-folder] agent ${agentId}: no environment for its conversation: ${errMessage(err)}`,
      );
    }
    for (const event of officeState.updateAgent(agentId, { cwd: to }))
      emit(event);
    const follows =
      env !== null &&
      (await claudeSessionFollows(agentId, managed, from, to, env));
    await tellNewFolder(agentId, managed, { why, from, to, follows });
  }

  // The chat line of an agent that left its folder. Without `follows`, its
  // conversation ends first and a new one in the new folder hands off from it;
  // that clears the chat. With no conversation there is nothing to end.
  async function tellNewFolder(
    agentId: string,
    managed: ManagedAgent,
    change: { why: TakenFolder; from: string; to: string; follows: boolean },
  ): Promise<void> {
    const { why, from, to, follows } = change;
    if (
      !follows &&
      (managed.sessionManager.sessionId !== null ||
        managed.settingHandoffSource !== null)
    )
      await startInFolder(agentId, from, to);
    if (agents.get(agentId) === managed)
      addLogEntry(
        agentId,
        "system",
        msg(`systemEntries.officeFolder.${why}`, { from, to }),
      );
  }

  // Moves the files of a Claude agent's conversation from the folder it left.
  // False when the conversation cannot go on in the new one: another engine,
  // whose conversation keeps its folder, or files that are not there.
  async function claudeSessionFollows(
    agentId: string,
    managed: ManagedAgent,
    from: string,
    to: string,
    { env }: SessionFilesEnv,
  ): Promise<boolean> {
    const { sessionId } = managed.sessionManager;
    if (!sessionId || managed.info.agentType !== "claude") return false;
    try {
      await restoreEngineSession(agentId, managed, sessionId, from, env);
      const moved = await moveClaudeSessionFileOnHost(sessionId, from, to, env);
      if (
        !moved.ok ||
        !(
          moved.moved ||
          (await claudeSessionFileExistsOnHost(to, sessionId, env))
        )
      )
        return false;
      persistSessionCwd(agentId, sessionId, to);
      armSettingsNotice(managed, { cwd: { from, to } }, "Isomux", false);
      return true;
    } catch (err) {
      console.error(
        `[office-folder] agent ${agentId}: its conversation did not follow to ${to}: ${errMessage(err)}`,
      );
      return false;
    }
  }

  // The env that finds the files of the agent's conversation. Throws when an
  // env file cannot load.
  function sessionFilesEnv(managed: ManagedAgent): SessionEnv {
    try {
      return buildSessionEnv(managed);
    } catch {
      return buildEnvForUserId(managed.info.userId);
    }
  }

  return { leaveFolder, tellNewFolder, sessionFilesEnv };
}

export function backendSessionHasFixedCwd(
  agentType: AgentInfo["agentType"],
): boolean {
  return agentType === "codex" || agentType === "opencode";
}

// The folder a killed agent comes back in, and the session it resumes. A
// member's folder is checked through their host, so this can wait.
export async function reviveFolder(
  agentId: string,
  entry: AgentHistoryEntry,
  home: string,
): Promise<{ cwd: string; resumeFromSession: string | null }> {
  // 6. Resolve cwd; fall back to home if the saved path is gone or
  // missing entirely (legacy entries).
  const isolated = memberFolderHost(entry.userId) !== null;
  let resolvedCwd: string = entry.cwd ?? home;
  if (isolated) {
    if (await agentCwdProblem(resolvedCwd, entry.userId)) {
      console.warn(
        `[revive] cwd "${resolvedCwd}" for ${entry.name} is invalid; falling back to ~`,
      );
      resolvedCwd = home;
    }
  } else
    try {
      validateCwd(resolvedCwd);
    } catch {
      console.warn(
        `[revive] cwd "${resolvedCwd}" for ${entry.name} is invalid; falling back to ~`,
      );
      resolvedCwd = homedir();
    }

  // 7. Pick a resume session. Prefer the kill-time lastSessionId; for
  // legacy entries (no stamp), use the most recent .jsonl on disk so the
  // historical transcript can be surfaced. The fresh-fallback path in
  // restoreOrReviveAgent handles the case where the SDK can't actually
  // resume that session id.
  let resumeFromSession: string | null = entry.lastSessionId ?? null;
  if (!resumeFromSession) {
    const sessions = listAgentSessions(agentId);
    resumeFromSession = sessions[0]?.sessionId ?? null;
  }

  // cwd is a property of the session: if the resumed session recorded its own
  // cwd, prefer it over the killed-agent history snapshot (resolved above) so
  // the agent revives in the directory that session actually ran in. Keep the
  // snapshot fallback when the stored cwd is gone/invalid.
  if (resumeFromSession) {
    const sessionCwd = getSessionCwd(agentId, resumeFromSession);
    if (sessionCwd) {
      if (isolated) {
        if (!(await agentCwdProblem(sessionCwd, entry.userId)))
          resolvedCwd = resolveAgentCwd(sessionCwd, entry.userId);
      } else
        try {
          resolvedCwd = validateCwd(sessionCwd);
        } catch {
          // Stored session cwd unavailable - keep the step-6 fallback.
        }
    }
  }

  return { cwd: resolvedCwd, resumeFromSession };
}
