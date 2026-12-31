// The message queue of an agent: the flush, cancel, stop, release and recovery functions of server/agent-manager.ts, the parts of its events
// that touch the queue, and the queue's part of a restore (server/agent-restore.ts).
import { closure } from "../closure.ts";
import { between, functionText, read } from "../text.ts";

const NAMES = [
  "flushStillWanted",
  "requestFlush",
  "flushQueue",
  "cancelQueued",
  "canDemote",
  "demoteToLazy",
  "pickAutoResumeSessionId",
  "clearStaleAutoResumeState",
  "resumeIdOrDrop",
  "dropUnresumableSession",
  "scheduleFailedTurnRecovery",
  "failedTurnLeft",
  "recoverQueueAfterFailedTurn",
  "claimUnsavedRecovery",
  "recoverRequeueInError",
  "claimAutoResume",
  "startFreshAfterError",
  "updateState",
  "abort",
  "tryHotAbort",
  "sendNow",
  "releaseBackendHold",
  "ownedTurnFailure",
  "beginTurn",
  "canReleaseForEnv",
  "releaseForEnvNow",
  "releaseForEnv",
  "sessionStartFailed",
];

export default () => {
  const manager = read("server/agent-manager.ts");
  const restore = read("server/agent-restore.ts");
  return closure({
    name: "createTurnQueue",
    from: ["server/agent-manager.ts", "server/agent-restore.ts"],
    returns: [
      ...NAMES,
      "onSessionId",
      "onTurnEnd",
      "conversationAtBoot",
      "onRestore",
    ],
    // The waits before a recovery are steps of the model, and its folder is fine.
    given: ["afterStopShows", "folderAfterFailedTurn"],
    body: `${NAMES.map((name) => functionText(manager, name)).join("\n")}
${between(manager, "const failedTurnRecoveries = new Map", ";")}
// system_init: the new session id, and its last write.
function onSessionId(agentId: string, managed: any, sessionId: string) {
${between(manager, "          managed.sessionManager.adoptSessionId(sessionId);\n", "bindUnsavedSessionId(managed, sessionId);\n")}
          if (recordNamed) persistQueueState(agentId, managed);
          persistAll();
}
// turn_completed: the parts that touch the queue, the record and the turn. The desk state between them is the model's.
function onTurnEnd(agentId: string, ev: any, sessionGone: boolean, isProviderCapacity: boolean, isProviderNoAnswer: boolean, settleDesk: () => void) {
${between(manager, "        {\n          // A completed turn ends a failure streak", "startedAt: m.turnStartedAt,\n            });\n        }")}
${between(manager, "        {\n          const m = agents.get(agentId);\n          if (\n            m &&\n            !sessionGone &&\n            clearUnsaved", "            persistQueueState(agentId, m);\n        }")}
        {
          const m = agents.get(agentId);
          if (m) drainBoundaryClaim(agentId, m);
        }
        const managed = agents.get(agentId);
        settleDesk();
${between(manager, "        // the orchestrator layer.\n        const turn = managed?.sessionManager.pendingTurn;", "          else turn.resolve();\n        }")}
}
function conversationAtBoot(clamped: any) {
  const opts = { lazy: true };
${between(restore, "    const persisted = readPersistedQueueRecord(clamped.id);", "      : clamped;\n")}
  return { p, persisted };
}
function onRestore(p: any, persisted: any, managed: any, resumeSessionId: any, droppedState: any, history: any[]) {
${between(restore, "    if (persisted) {\n", "          ],\n        };\n    }")}
    agents.set(p.id, managed);
${between(restore, "    const dropped = p.lastSessionId && droppedState", "history.length > 0,\n    );")}
    return resent;
}`,
  });
};
