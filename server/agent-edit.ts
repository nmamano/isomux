// A member's edit of an agent: its name, folder, look, instructions, model and
// the other settings, with the swap of its session and the roll back when that
// swap fails. createAgentManager (server/agent-manager.ts) wires it.
import { errMessage } from "../shared/errors.ts";
import { msg, type LogText } from "../shared/i18n/log-message.ts";
import type { OfficeState } from "../shared/office-state.ts";
import type {
  AgentBackendType,
  AgentInfo,
  AgentState,
  EffortLevel,
} from "../shared/types.ts";
import type { AgentVoiceChange } from "../shared/voice.ts";
import { backendSessionHasFixedCwd } from "./agent-folder-change.ts";
import { resolveAgentCwd } from "./agent-folder.ts";
import {
  validateCodexSandbox,
  validateEffort,
  validateModelFamily,
  validatePermissionMode,
} from "./agent-validators.ts";
import { autoHandoffTokensOf, autoHandoffTrigger } from "./auto-handoff.ts";
import type { StoredSessionState } from "./backends/types.ts";
import {
  claudeSessionFileExistsOnHost,
  moveClaudeSessionFileOnHost,
} from "./cwd-utils.ts";
import { limitedClaudeFamiliesForUserId } from "./env-loader.ts";
import type {
  AgentEvent,
  ManagedAgent,
  SettingHandoffRequest,
} from "./internal-types.ts";
import { persistSessionCwd } from "./persistence.ts";
import type { SafeId } from "./safe-id.ts";
import type { SettingsNoticeArm } from "./settings-notice.ts";

type SessionEnv = { [key: string]: string | undefined } | undefined;

export interface AgentEditDeps {
  agents: Map<string, ManagedAgent>;
  officeState: OfficeState;
  emit: (event: AgentEvent) => void;
  addLogEntry: (agentId: string, kind: "system", content: LogText) => void;
  updateState: (agentId: string, state: AgentState) => void;
  // A new engine, or a new folder, with a handoff from the conversation.
  newConversation: (
    agentId: string,
    targetAgentType: AgentBackendType | undefined,
    engineOverrides:
      | {
          modelFamily?: string;
          effort?: EffortLevel | null;
          permissionMode?: AgentInfo["permissionMode"];
          codexSandbox?: AgentInfo["codexSandbox"];
        }
      | undefined,
    opts: {
      setting: Omit<SettingHandoffRequest, "previousSessionId" | "cutTurn">;
    },
  ) => Promise<void>;
  requestFlush: (agentId: string, label: string) => void;
  sessionFilesEnv: (managed: ManagedAgent) => SessionEnv;
  restoreEngineSession: (
    agentId: string,
    managed: ManagedAgent,
    sessionId: string,
    cwd: string,
    env: SessionEnv,
  ) => Promise<void>;
  resumeIdOrDrop: (agentId: string, managed: ManagedAgent) => SafeId | null;
  dropUnresumableSession: (
    agentId: string,
    managed: ManagedAgent,
    known: StoredSessionState,
  ) => void;
  stampCurrentEngine: (
    agentId: string,
    managed: ManagedAgent,
    sessionId: string,
  ) => void;
  armSettingsNotice: (
    managed: ManagedAgent,
    changes: SettingsNoticeArm["changes"],
    by: string,
    restarts: boolean,
  ) => void;
  armAutoHandoffFromEdit: (agentId: string, managed: ManagedAgent) => void;
  invalidateContextMeasurement: (managed: ManagedAgent) => void;
  repickSubscriptionWindow: (managed: ManagedAgent) => void;
}

export function createAgentEdit(deps: AgentEditDeps) {
  const {
    agents,
    officeState,
    emit,
    addLogEntry,
    updateState,
    newConversation,
    requestFlush,
    sessionFilesEnv,
    restoreEngineSession,
    resumeIdOrDrop,
    dropUnresumableSession,
    stampCurrentEngine,
    armSettingsNotice,
    armAutoHandoffFromEdit,
    invalidateContextMeasurement,
    repickSubscriptionWindow,
  } = deps;

  async function editAgent(
    agentId: string,
    changes: {
      name?: string;
      cwd?: string;
      outfit?: AgentInfo["outfit"];
      customInstructions?: string;
      modelFamily?: string;
      effort?: EffortLevel | null;
      permissionMode?: AgentInfo["permissionMode"];
      codexSandbox?: AgentInfo["codexSandbox"];
      agentType?: AgentInfo["agentType"];
      autoHandoff?: boolean;
      autoHandoffTokens?: number;
      voiceNames?: AgentVoiceChange;
      // Internal callers only (the office's free-model switch and repick).
      // A modelFamily change without it deletes the agent's officeFreeModel.
      officeFreeModel?: string;
    },
    // Who made the edit, for the settings notice. An edit without one (an
    // internal caller) arms no notice.
    changedBy?: string,
  ) {
    const managed = agents.get(agentId);
    if (!managed) return;

    // Engine switch. Changing the engine isn't a normal field edit: it starts a
    // FRESH conversation on the new engine (the current one is preserved in the
    // resume history, not lost). The dialog sends the new engine's chosen
    // model/effort/permission/sandbox, which we hand to newConversation as
    // overrides - it validates each against the target engine (undefined falls
    // back to that engine's default), recomputes capabilities, persists the old
    // session's topic (so it shows in the resume picker), and wipes the live
    // chat. Metadata edited in the same save (name/cwd/outfit/customInstructions)
    // is applied first; cwd was already validated by the route handler. We
    // deliberately do NOT move the old session's files - it's abandoned to
    // history under its own engine/cwd.
    //
    // No rollback wrapper here, unlike the normal path below. The
    // session-recreate rollback that path carries is moot for this branch:
    // newConversation installs NO session (release-on-clear - a blank
    // conversation holds no subprocess), so there is no failed install to
    // unwind. What keeps the pair safe is narrower than "nothing can fail",
    // though - it is that every step newConversation runs BEFORE the engine
    // change is deliberately non-throwing: emitQueueUpdate does no disk I/O,
    // persistQueueState is the best-effort wrapper, and persistSessionTopic
    // logs its I/O errors inside updateSessionsMap. Let any of them
    // start propagating and this branch half-applies - the new name lands, the
    // engine does not - and then it needs the snapshot/revert treatment the
    // normal path gets. Pinned by "a failing session-topic write does NOT
    // strand an engine switch half-applied" (routes-agents-update.test.ts).
    if (
      (changes.agentType === "claude" ||
        changes.agentType === "codex" ||
        changes.agentType === "opencode") &&
      changes.agentType !== managed.info.agentType
    ) {
      const meta: Parameters<typeof officeState.editAgent>[1] = {};
      if (changes.name) meta.name = changes.name;
      if (changes.cwd)
        meta.cwd = resolveAgentCwd(changes.cwd, managed.info.userId);
      if (changes.outfit) meta.outfit = changes.outfit;
      if (changes.customInstructions !== undefined)
        meta.customInstructions = changes.customInstructions;
      if (typeof changes.autoHandoff === "boolean")
        meta.autoHandoff = changes.autoHandoff;
      if (typeof changes.autoHandoffTokens === "number")
        meta.autoHandoffTokens = changes.autoHandoffTokens;
      if (changes.voiceNames) meta.voiceNames = changes.voiceNames;
      if (Object.keys(meta).length > 0) {
        for (const event of officeState.editAgent(agentId, meta)) emit(event);
      }
      // A rename carries the agent's tasks along (task 83f71be9). This path
      // never rolls the name back, so the tasks follow it before the engine
      // switch, which can fail.
      for (const event of officeState.syncAssigneeName(agentId)) emit(event);
      // The new conversation hands off from the current one, on the new
      // engine (auto-handoff-design.md section 8).
      const from = managed.info.agentType;
      await newConversation(
        agentId,
        changes.agentType,
        {
          modelFamily: changes.modelFamily,
          effort: changes.effort,
          permissionMode: changes.permissionMode,
          codexSandbox: changes.codexSandbox,
        },
        {
          setting: {
            change: { kind: "engine", from, to: changes.agentType },
            ...(changedBy ? { changedBy } : {}),
          },
        },
      );
      return;
    }

    // Backend-specific validation. OfficeState can't reach the backend layer,
    // so we validate here and pass already-canonicalized values to it. NOTE:
    // the REST edit dep (office-agents-routes.ts) already rejected a mismatched modelFamily
    // with 422 invalid_model_family - the coercion below is canonicalization
    // for internal callers, not input laundering for the API surface.
    const validated: Parameters<typeof officeState.editAgent>[1] = {};

    if (changes.name) validated.name = changes.name;
    // The agent's manager's folder (agent-folder.ts), never the caller's.
    if (changes.cwd)
      validated.cwd = resolveAgentCwd(changes.cwd, managed.info.userId);
    if (changes.outfit) validated.outfit = changes.outfit;
    if (changes.customInstructions !== undefined)
      validated.customInstructions = changes.customInstructions;
    if (typeof changes.autoHandoff === "boolean")
      validated.autoHandoff = changes.autoHandoff;
    if (typeof changes.autoHandoffTokens === "number")
      validated.autoHandoffTokens = changes.autoHandoffTokens;
    if (changes.voiceNames) validated.voiceNames = changes.voiceNames;
    if (changes.modelFamily) {
      validated.modelFamily = validateModelFamily(
        managed.info.agentType,
        changes.modelFamily,
      );
      if (changes.officeFreeModel)
        validated.officeFreeModel = changes.officeFreeModel;
    }
    // Families limited in the agent owner's env; mode and effort are checked
    // against the post-update modelFamily.
    const limited = limitedClaudeFamiliesForUserId(managed.info.userId);
    if (changes.permissionMode) {
      validated.permissionMode = validatePermissionMode(
        managed.info.agentType,
        changes.permissionMode,
        validated.modelFamily ?? managed.info.modelFamily,
        limited,
      );
    }
    if (changes.codexSandbox && managed.info.agentType === "codex") {
      const valid = validateCodexSandbox(changes.codexSandbox);
      if (valid) validated.codexSandbox = valid;
    }
    if (changes.effort !== undefined) {
      // Validate against the post-update modelFamily so a paired model+effort
      // change is consistent. An explicit null clears it (the stored field is
      // never null): the agents route already put the model's default effort
      // here when it could read the model's levels, else DEFAULT_EFFORT.
      const targetModelFamily =
        validated.modelFamily ?? managed.info.modelFamily;
      validated.effort = validateEffort(
        managed.info.agentType,
        targetModelFamily,
        changes.effort ?? undefined,
        limited,
      );
    }
    // Cross-update sanitization: if modelFamily changed but effort wasn't part
    // of this edit, the existing effort may now be invalid (e.g. "max" survives
    // on an agent whose model just moved from opus to sonnet). Re-validate
    // against the new model and downgrade if needed.
    if (validated.modelFamily && validated.effort === undefined) {
      validated.effort = validateEffort(
        managed.info.agentType,
        validated.modelFamily,
        managed.info.effort,
        limited,
      );
    }

    // cwd is a property of the session: changing it must retarget the live
    // backend session (a backend process's cwd is fixed at spawn), so all the
    // cwd side effects - the Claude file move, the stored-cwd stamp, the Codex
    // thread drop - are deferred into the replace transaction below, where they
    // can be rolled back together with the mirror if the session install fails.
    // Capture the pre-mutation cwd + the agent's current identity env now (env is
    // stable across this edit - username isn't an editable field here).
    const cwdChanging = !!validated.cwd && validated.cwd !== managed.info.cwd;
    const oldCwd = managed.info.cwd;
    const targetCwd = validated.cwd;
    const cwdMoveEnv = cwdChanging ? sessionFilesEnv(managed) : undefined;

    // Snapshot of all editable fields, captured BEFORE the mutation lands.
    // Used to roll the full edit back if session recreate fails - matches the
    // prior withAgentRollback contract, where the entire `updated` partial was
    // reverted on throw (not just the recreate-relevant subset).
    const snapshot: Partial<AgentInfo> = {
      name: managed.info.name,
      cwd: managed.info.cwd,
      outfit: managed.info.outfit,
      customInstructions: managed.info.customInstructions,
      // The version token travels WITH the blob (lockstep invariant): a
      // rollback that restored the blob but kept the bumped token would leave
      // the stored token underived from the stored blob, and every client -
      // which never saw an agent_updated for the held-back edit - would false-
      // 409 on its next valid instructions edit.
      customInstructionsVersion: managed.info.customInstructionsVersion,
      permissionMode: managed.info.permissionMode,
      modelFamily: managed.info.modelFamily,
      effort: managed.info.effort,
      codexSandbox: managed.info.codexSandbox,
      autoHandoff: managed.info.autoHandoff,
      autoHandoffTokens: managed.info.autoHandoffTokens,
      officeFreeModel: managed.info.officeFreeModel,
      // Only with a voice in this edit: another edit can save one while this
      // one waits for its session, and a failure here must not undo it.
      ...(validated.voiceNames ? { voiceNames: managed.info.voiceNames } : {}),
    };

    // Funnel through OfficeState.editAgent - single source of truth for
    // dedup + delta detection + AgentInfo mutation + event creation.
    // emitEvents inside fires onChange (persistence); the wire broadcast is
    // held until after the session-recreate side effect succeeds.
    const events = officeState.editAgent(agentId, validated);
    if (events.length === 0) return;
    // Switched off before its brief turn started: the armed handoff does not
    // happen. A brief turn already running finishes and hands off.
    if (
      managed.info.autoHandoff === false &&
      managed.autoHandoffPhase &&
      managed.autoHandoffPhase.kind === "auto" &&
      !managed.autoHandoffPhase.briefStarted
    ) {
      managed.autoHandoffPhase = null;
      requestFlush(agentId, "auto-handoff release");
    }
    // A new token value before the brief turn started: the armed handoff
    // follows it, or does not happen when the context is now below it.
    const phase = managed.autoHandoffPhase;
    if (
      phase &&
      phase.kind === "auto" &&
      !phase.briefStarted &&
      events[0].type === "agent_updated" &&
      events[0].changes.autoHandoffTokens !== undefined
    ) {
      const snap = managed.contextUsage;
      const trigger =
        snap && autoHandoffTrigger(snap, autoHandoffTokensOf(managed.info));
      if (snap && trigger && snap.totalTokens >= trigger.tokens) {
        phase.trigger = trigger;
      } else {
        managed.autoHandoffPhase = null;
        requestFlush(agentId, "auto-handoff release");
      }
    }
    // After editAgent, managed.info has the new values, so createSession reads
    // them correctly. On failure we revert via officeState.updateAgent - that
    // hits onChange (persists the rollback) but not emit, so the wire
    // never sees either direction. Matches the prior withAgentRollback contract.
    const updated = events[0].type === "agent_updated" ? events[0].changes : {};
    const settingTriggersReplace = !!(
      updated.modelFamily ||
      updated.effort ||
      updated.permissionMode ||
      updated.codexSandbox
    );
    const isClaude = managed.info.agentType === "claude";

    // Codex and pinned OC1 sessions keep their birth directory. A 2026-08-28
    // OC1 probe showed that a repo-B request against a repo-A session still
    // ran its tool in repo A. Both therefore start fresh after a cwd edit.
    const fixedCwdChange =
      cwdChanging && backendSessionHasFixedCwd(managed.info.agentType);
    // Such a change with a conversation to carry starts a new conversation
    // through newConversation, which hands off from the current one
    // (auto-handoff-design.md section 8), at the end of this edit. The session
    // is closed there, so no replace runs here: the next session reads the
    // edited fields. With no conversation, the replace below starts a fresh
    // session in the new folder.
    const folderHandoff =
      fixedCwdChange &&
      (managed.sessionManager.sessionId !== null ||
        managed.settingHandoffSource !== null);
    // A cwd change retargets the session. If a live backend process exists it
    // must be replaced (a process's cwd is fixed at spawn); if not, relocating the
    // on-disk session file + restamping its cwd is enough - the next message
    // resumes there (createSession always resumes at managed.info.cwd). Setting
    // changes (model/effort/permission/sandbox) replace regardless, as before.
    const needReplace =
      !folderHandoff &&
      (settingTriggersReplace ||
        (cwdChanging && managed.sessionManager.session !== null));
    // Claude relocates its active session's files on ANY cwd change that has a
    // session id - live or lazily-restored (session null, sessionId set) - so a
    // later resume finds the .jsonl under the new project dir. Matches the
    // pre-per-session-cwd behavior, which moved files gated only on sessionId.
    const needClaudeFileMove =
      cwdChanging && isClaude && managed.sessionManager.sessionId !== null;

    // What the settings notice names: the applied delta, so a value a
    // validator changed (an effort the new model lacks) shows as applied.
    const noticeChanges: SettingsNoticeArm["changes"] = {};
    for (const field of [
      "modelFamily",
      "effort",
      "permissionMode",
      "codexSandbox",
    ] as const) {
      const to = updated[field];
      const from = snapshot[field];
      if (to !== undefined && from !== undefined)
        noticeChanges[field] = { from, to };
    }
    if (cwdChanging && targetCwd)
      noticeChanges.cwd = { from: oldCwd, to: targetCwd, typedTo: changes.cwd };

    if (needReplace || needClaudeFileMove) {
      const activeSessionId = managed.sessionManager.sessionId;
      let claudeFileMoved = false;

      // Claude cwd change: relocate the active session's files to the new project
      // dir BEFORE any resume so createSession finds them there. A failed move
      // means Claude can't locate the .jsonl, so abort the whole edit (roll the
      // mirror back, reverse any partial move) rather than stamp the session into
      // a cwd it can't be resumed from - keeps source-of-truth metadata honest.
      if (needClaudeFileMove && activeSessionId && targetCwd) {
        // The engine may have swept the files while the agent was idle: put
        // back what the office's store has, in the folder they move from.
        await restoreEngineSession(
          agentId,
          managed,
          activeSessionId,
          oldCwd,
          cwdMoveEnv,
        );
        const moved = await moveClaudeSessionFileOnHost(
          activeSessionId,
          oldCwd,
          targetCwd,
          cwdMoveEnv,
        );
        if (!moved.ok) {
          // These two errors reach a person only as the edit route's API
          // error (edit_failed), so they stay English like every API error.
          officeState.updateAgent(agentId, snapshot);
          // Reverse a partial move so the file ends up where the rolled-back
          // mirror says it is. If the reverse itself fails the on-disk location no
          // longer matches oldCwd - surface that rather than mislead the user.
          let reversed = true;
          if (moved.moved) {
            reversed = (
              await moveClaudeSessionFileOnHost(
                activeSessionId,
                targetCwd,
                oldCwd,
                cwdMoveEnv,
              )
            ).ok;
          }
          throw new Error(
            `Failed to move session files to ${targetCwd}: ${moved.error}. ` +
              (reversed
                ? `cwd change aborted; the session stays in ${oldCwd}.`
                : `cwd change aborted, but the session files could not be moved ` +
                  `back and now live in ${targetCwd}; resume may fail until they ` +
                  `are restored.`),
          );
        }
        // A session whose .jsonl is missing at BOTH ends would otherwise get
        // stamped into a cwd it can't be resumed from. Keep it only if the file
        // actually lives at the target now - either we just moved it, or it was
        // already there. An isolated member's transcript is looked up through
        // their host.
        let fileAtTarget = moved.moved;
        if (!fileAtTarget) {
          try {
            fileAtTarget = await claudeSessionFileExistsOnHost(
              targetCwd,
              activeSessionId,
              cwdMoveEnv,
            );
          } catch (err) {
            // Nothing moved (moved.moved is false), so only the mirror rolls back.
            officeState.updateAgent(agentId, snapshot);
            throw new Error(
              `Could not look for the session files in ${targetCwd}: ` +
                `${errMessage(err)}. cwd change aborted; the session stays in ` +
                `${oldCwd}.`,
              { cause: err },
            );
          }
        }
        // Gone at both ends, and the store had none: no resume can work.
        // The folder applies, and the agent starts a new conversation there,
        // with a line that says so. Known gap: with a live session, the drop
        // (chat cleared, id dropped) is not rolled back when the replace
        // below throws: the old process stays bound in the old folder, with
        // the chat cleared and no id. Rare: a live process whose transcript
        // is gone, and a failed replace.
        if (!fileAtTarget) dropUnresumableSession(agentId, managed, "missing");
        claudeFileMoved = moved.moved;
      }

      // Replace the live session when needed. A fixed-cwd change forces a fresh
      // session; Claude passes its active session through and resumes it at the
      // new cwd. Skipped in the lazy case.
      if (needReplace) {
        // A fixed-cwd change gets here only with no conversation
        // (folderHandoff), so there is no session to resume.
        const sessionId = fixedCwdChange
          ? null
          : resumeIdOrDrop(agentId, managed);
        // The resumed conversation hears what changed on its next turn; a
        // fresh one has nothing the change could explain. Armed before the
        // swap: the swap flushes queued messages before it returns, and the
        // first of them must carry the notice. Restored if the swap fails.
        const priorNotice = managed.settingsNotice;
        if (changedBy && sessionId)
          armSettingsNotice(managed, noticeChanges, changedBy, true);
        try {
          await managed.sessionManager.replaceWith(
            managed,
            sessionId,
            // Settings-driven swap: a mid-flight flush turn cancelled by this
            // replace gets the reason stamped on its SessionSwappedError, so
            // flushQueue's handler can word the interrupt as expected behavior
            // instead of a stall.
            "settings",
          );
        } catch (err) {
          // replaceSession failed before installing the fresh session: the old
          // session still stands.
          managed.settingsNotice = priorNotice;
          officeState.updateAgent(agentId, snapshot);
          // Roll the Claude file move back so the on-disk session location stays
          // consistent with the rolled-back mirror. Surface a reverse failure -
          // otherwise the user sees only the replace error while the file sits in
          // the target cwd.
          if (claudeFileMoved && activeSessionId && targetCwd) {
            const rev = await moveClaudeSessionFileOnHost(
              activeSessionId,
              targetCwd,
              oldCwd,
              cwdMoveEnv,
            );
            if (!rev.ok) {
              addLogEntry(
                agentId,
                "system",
                msg("systemEntries.cwdMoveBackFailed", {
                  previous: oldCwd,
                  target: targetCwd,
                }),
              );
            }
          }
          throw err;
        }
        // A backend can report system_init only at its first send (OpenCode),
        // so stamp the resumed session now. Otherwise a resume before that
        // turn restores the old model from the stale stamp (task a987d05b).
        if (sessionId) stampCurrentEngine(agentId, managed, sessionId);
        // A new session is a fresh start: an agent an error stopped (a
        // session that could not start, task eecaaedc) runs its queue again.
        if (managed.info.state === "error") {
          updateState(agentId, "waiting_for_response");
          requestFlush(agentId, "settings edit");
        }
      }

      // Record the active session's new cwd as source of truth (after any replace
      // succeeded). Only the Claude same-session case needs an explicit stamp;
      // fresh sessions (Codex cwd change, or a from-scratch session) get stamped
      // by system_init's ensureSessionCwd.
      if (
        cwdChanging &&
        isClaude &&
        managed.sessionManager.sessionId &&
        targetCwd
      ) {
        persistSessionCwd(agentId, managed.sessionManager.sessionId, targetCwd);
        // No process to swap, but the next wake resumes this conversation in
        // the new folder, so the agent hears of it too.
        if (!needReplace && changedBy)
          armSettingsNotice(managed, noticeChanges, changedBy, false);
      }
    }

    // A committed model change invalidates the context-fullness measurement
    // (taken against the old model's window) without resetting the
    // conversation. Effort/permission/sandbox changes preserve it - same
    // window, same transcript. Runs only after the replace above succeeded
    // (a throw rolled the edit back, so the old measurement still stands).
    if (updated.modelFamily) {
      invalidateContextMeasurement(managed);
      // The headline usage window depends on the model.
      repickSubscriptionWindow(managed);
    }
    // A new token value, or the switch going on, arms at once when the
    // latest sample is already at or above the trigger: the next message
    // starts the handoff. After the invalidation, so a model change in the
    // same edit does not arm from the old window's sample.
    if (updated.autoHandoffTokens !== undefined || updated.autoHandoff === true)
      armAutoHandoffFromEdit(agentId, managed);

    // A rename carries the agent's tasks along (task 83f71be9). It runs only
    // once the edit can no longer roll back, so a failed rename writes no task.
    events.push(...officeState.syncAssigneeName(agentId));
    // An edit of the other provider's voice can have gone out while this one
    // waited.
    if (updated.voiceNames) updated.voiceNames = managed.info.voiceNames;
    for (const event of events) emit(event);
    if (folderHandoff && targetCwd)
      await newConversation(agentId, undefined, undefined, {
        setting: {
          change: { kind: "folder", from: oldCwd, to: targetCwd },
          ...(changedBy ? { changedBy } : {}),
        },
      });
  }

  return { editAgent };
}
