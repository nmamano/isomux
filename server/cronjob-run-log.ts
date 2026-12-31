// The log of a schedule's run: each event of the engine becomes an entry, and
// its usage goes to the run's session.
import { PROCESS_STOP_DEATH_MS, processStopLine } from "./process-stop-text.ts";
import { stopEndsEngine, type ProcessStop } from "./process-guard.ts";
import {
  logTextFields,
  msg,
  type LogMessage,
  type LogText,
} from "../shared/i18n/log-message.ts";
import { usageLimitStoppedText } from "./limit-resume.ts";
import { prepareLogEntry } from "./persistence.ts";
import {
  cronjobRunStreamId,
  type Attachment,
  type Cronjob,
  type CronjobRun,
  type LogEntry,
} from "../shared/types.ts";
import { FAILED_EDIT_TEXT_KEY } from "../shared/failed-edit.ts";
import type { NormalizedEvent } from "./backends/types.ts";
import { runSplitWriter } from "./usage-split.ts";
import { rowNamesNoSession } from "./cronjob-restart.ts";
import { turnStoppedText } from "./cronjob-run-state.ts";
import type { RunSlots, SessionRun } from "./cronjob-run-slots.ts";
import type {
  CronjobEvent,
  CronjobManagerDeps,
} from "./cronjob-manager-deps.ts";

// The line of the process guard while the death it caused is still news.
export function stoppedByGuard(active: SessionRun): LogText | null {
  const stop = active.processesStopped;
  return stop && Date.now() - stop.at < PROCESS_STOP_DEATH_MS
    ? stop.line
    : null;
}

export function loginHintText(active: SessionRun): LogMessage {
  return active.agentType === "opencode"
    ? msg("systemEntries.scheduleRun.signInOpenCode")
    : msg("systemEntries.scheduleRun.signIn", {
        provider: active.agentType === "claude" ? "Claude" : "Codex",
      });
}

// After auth_needed the hint is the run's line and reason: the provider's
// own words (a plain string, or none) stay out, since they can name a CLI
// sign-in command (task 604d052b). An error Isomux wrote stays.
export function silentAuthFailure(
  active: SessionRun,
  error: LogText | undefined,
): boolean {
  return (
    active.authNeeded === true &&
    (error === undefined || typeof error === "string")
  );
}

export type RunLog = ReturnType<typeof createRunLog>;

export function createRunLog(ctx: {
  deps: CronjobManagerDeps;
  slots: RunSlots;
  jobOf: (jobId: string) => Cronjob | undefined;
  jobIdForRun: (runId: string) => string | null;
  eventHandler: (e: CronjobEvent) => void;
}) {
  const { deps, slots, jobOf, jobIdForRun, eventHandler } = ctx;
  const { clock } = deps;
  const {
    updateRun,
    findRun,
    appendRunLog,
    loadRunSessionsMap,
    ensureRunSessionClaudeConfigDir,
    accumulateRunSessionUsage,
  } = deps.persistence;

  // Translate a NormalizedEvent into cron's LogEntry / sessions.json side
  // effects. Mirror of agent-manager.processNormalizedEvent, but with the cron
  // writeLog signature (which routes to the run's <runId>/<sessionId>.jsonl).
  //
  // Per-turn lifecycle (finalize on turn_completed, error termination, etc.)
  // lives in consumeUntilTurnCompleted - this function only logs / accumulates
  // and never closes the session.
  // A run's usage split: its turns are the schedule's (server/usage-split.ts).
  const runSplit = runSplitWriter(
    loadRunSessionsMap,
    accumulateRunSessionUsage,
  );

  function processNormalizedEvent(active: SessionRun, ev: NormalizedEvent) {
    runSplit.observe(active, ev);
    switch (ev.kind) {
      case "system_init": {
        const sessionId = ev.sessionId;
        if (sessionId && !active.sessionId) {
          active.sessionId = sessionId;
          if (active.launchedClaudeConfigDir) {
            ensureRunSessionClaudeConfigDir(
              active.jobId,
              active.runId,
              sessionId,
              active.launchedClaudeConfigDir,
            );
          }
          // If the backend assigned a different id than rootSessionId, update
          // the run row so the transcript loads correctly. On resume the same
          // id is reused, so this branch only fires for fresh-fire init or a
          // forked-then-resumed leaf where currentSessionId is already in sync.
          if (sessionId !== active.rootSessionId) {
            // The root is set once, over the placeholder. After that it is
            // fixed history, and the leaf is currentSessionId.
            const first = rowNamesNoSession(active);
            const patch: Partial<CronjobRun> = first
              ? { rootSessionId: sessionId, currentSessionId: sessionId }
              : { currentSessionId: sessionId };
            const updated = updateRun(active.jobId, active.runId, patch);
            if (updated) {
              if (first) active.rootSessionId = sessionId;
              eventHandler({ type: "cronjob_run_updated", run: updated });
            }
          }
          // Flush any pre-init log entries (errors, etc.) to the now-known
          // session's JSONL so they survive a reload.
          for (const entry of active.pendingEntries) {
            appendRunLog(active.jobId, active.runId, sessionId, entry);
          }
          active.pendingEntries = [];
        }
        break;
      }
      case "assistant_text": {
        active.lastAssistantText = ev.text;
        writeLog(active, "text", ev.text);
        break;
      }
      case "system_text": {
        writeLog(active, "system", ev.text);
        break;
      }
      case "file_view": {
        writeLog(active, "file-view", ev.title, undefined, ev.attachments);
        break;
      }
      case "task_lifecycle": {
        // Background-task breadcrumb - same shape as the agent path so cron
        // run transcripts also show background work start/settle.
        writeLog(active, "system", ev.label, {
          taskEvent: {
            taskId: ev.taskId,
            phase: ev.phase,
            ...(ev.report ? { report: ev.report } : {}),
          },
        });
        break;
      }
      case "permission_denied": {
        // Auto-denied tool call - same shape as the agent path so cron run
        // transcripts render the denial card too.
        const reason = ev.decisionReason || ev.message;
        writeLog(
          active,
          "system",
          reason
            ? msg("systemEntries.toolCallDeniedWithReason", {
                tool: ev.toolName,
                reason,
              })
            : msg("systemEntries.toolCallDenied", { tool: ev.toolName }),
          {
            permissionDenied: {
              toolUseId: ev.toolUseId,
              toolName: ev.toolName,
              message: ev.message,
              ...(ev.decisionReason
                ? { decisionReason: ev.decisionReason }
                : {}),
              ...(ev.agentId ? { agentId: ev.agentId } : {}),
            },
          },
        );
        break;
      }
      case "thinking": {
        writeLog(
          active,
          "thinking",
          ev.text,
          ev.durationMs != null ? { duration_ms: ev.durationMs } : undefined,
        );
        break;
      }
      case "tool_call": {
        active.toolCallTimestamps.set(ev.toolUseId, clock.now());
        writeLog(active, "tool_call", ev.name, {
          toolId: ev.toolUseId,
          input: ev.input,
        });
        break;
      }
      case "tool_result": {
        const callStart = active.toolCallTimestamps.get(ev.toolUseId);
        const duration_ms =
          ev.durationMs ?? (callStart ? clock.now() - callStart : undefined);
        if (callStart) active.toolCallTimestamps.delete(ev.toolUseId);
        writeLog(
          active,
          "tool_result",
          ev.content.slice(0, 10000),
          {
            toolUseId: ev.toolUseId,
            ...(duration_ms != null ? { duration_ms } : {}),
            ...(ev.isError != null ? { isError: ev.isError } : {}),
          },
          ev.attachments,
        );
        break;
      }
      case "approval_request": {
        writeLog(
          active,
          "error",
          msg("systemEntries.scheduleRun.permissionRequested"),
        );
        break;
      }
      case "input_request": {
        writeLog(
          active,
          "error",
          msg("systemEntries.scheduleRun.questionRequested"),
        );
        break;
      }
      case "turn_completed": {
        // Accumulate usage *before* the caller closes the session: close()
        // ends the stream.
        if (ev.usage)
          runSplit.accumulate(active, ev.usage, ev.cost ?? 0, {
            costMode: ev.costMode,
            usageId: ev.usageId,
          });
        if (
          ev.status !== "completed" &&
          !active.usageLimitReason &&
          !silentAuthFailure(active, ev.error)
        ) {
          // consumeUntilTurnCompleted adds the login hint before it
          // finalizes the run.
          writeLog(active, "error", ev.error ?? turnStoppedText(ev.status));
        }
        if (ev.status === "failed" && !ev.engineInput)
          active.outage = ev.outage;
        break;
      }
      case "usage_limit_stop": {
        active.limitStop = {
          resetsAtMs: ev.resetsAtMs,
          family: ev.family,
          keyCannotPay: ev.keyCannotPay,
        };
        // The run's one error line and reason (OpenCode: the turn's error).
        if (ev.resetsAtMs === undefined) break;
        active.usageLimitReason = usageLimitStoppedText(ev.resetsAtMs);
        writeLog(active, "error", active.usageLimitReason);
        break;
      }
      case "usage_update": {
        // Backend emitted running totals outside a turn boundary (Codex). Treat
        // it like a turn_completed for accumulation; no log/state side effects.
        runSplit.accumulate(active, ev.tokenUsage, 0);
        break;
      }
      case "compacted": {
        writeLog(
          active,
          "system",
          ev.summary
            ? msg("systemEntries.contextCompacted", { summary: ev.summary })
            : msg("systemEntries.contextCompactedNoSummary"),
        );
        break;
      }
      case "error": {
        // consumeUntilTurnCompleted adds the login hint before it finalizes
        // the run.
        if (!silentAuthFailure(active, ev.message))
          writeLog(active, "error", ev.message);
        break;
      }
      case "auth_needed": {
        active.authNeeded = true;
        break;
      }
    }
  }

  // The process guard stopped a run's processes. One line in the run's log,
  // also when the run has ended. As the agent manager's processesStopped.
  function processesStopped(
    runId: string,
    stop: ProcessStop,
    member: string | undefined,
  ): boolean {
    const jobId = jobIdForRun(runId);
    if (!jobId) return false;
    const owner = jobOf(jobId)?.userId;
    if (member !== undefined && owner !== member) return false;
    const line = processStopLine(stop);
    const active = slots.sessionOwners().find((run) => run.runId === runId);
    if (!active) emitRunErrorEntry(jobId, runId, line);
    else {
      writeLog(active, "error", line);
      if (stopEndsEngine(stop))
        active.processesStopped = { at: Date.now(), line };
    }
    return true;
  }

  function writeLog(
    active: SessionRun,
    kind: LogEntry["kind"],
    content: LogText,
    metadata?: Record<string, unknown>,
    attachments?: Attachment[],
    // `extra.id` overrides the generated entry id, so a REST boundary can thread
    // a correlation/ack id and the response's messageId === the persisted entry id.
    extra?: Partial<Pick<LogEntry, "id" | "diff" | "file" | "terminal">>,
    // mustPersist: a failed disk write is not broadcast, and the call returns
    // false (run-message acceptance, task 44872c41). Otherwise it returns true.
    opts?: { mustPersist?: boolean },
  ): boolean {
    // The guard's line says why already.
    if (kind === "error" && stoppedByGuard(active)) return true;
    if (kind === "error" && active.failedEditText !== undefined)
      metadata = { [FAILED_EDIT_TEXT_KEY]: active.failedEditText, ...metadata };
    const entry = prepareLogEntry({
      id: `log-${clock.now()}-${Math.random().toString(36).slice(2, 6)}`,
      agentId: active.streamId,
      timestamp: clock.now(),
      kind,
      ...logTextFields(content),
      ...(metadata ? { metadata } : {}),
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      ...(extra ?? {}),
    });
    if (active.sessionId) {
      const saved = appendRunLog(
        active.jobId,
        active.runId,
        active.sessionId,
        entry,
      );
      if (!saved && opts?.mustPersist) return false;
    } else {
      // Pre-init: buffer until processCronjobMessage(system/init) flushes us.
      active.pendingEntries.push(entry);
    }
    eventHandler({ type: "log_entry", entry, jobId: active.jobId });
    return true;
  }

  // A run has no sign-in card and no /clear, and the next run starts a fresh
  // session: the hint names the Integrations page instead of the chat
  // walkthrough. One wording covers a rejected sign-in and a rejected API key.
  function writeLoginHintIfAuthNeeded(active: SessionRun): void {
    if (!active.authNeeded) return;
    writeLog(active, "system", loginHintText(active));
  }

  // Append a one-off log entry without an active session. Used to surface
  // pre-flight errors (cwd invalid, leaf is a placeholder, etc.) so the user
  // sees them in the run transcript instead of the message vanishing.
  function emitRunErrorEntry(
    jobId: string,
    runId: string,
    message: LogText,
    metadata?: Record<string, unknown>,
  ) {
    const run = findRun(jobId, runId);
    if (!run) return;
    const sessionId = run.currentSessionId ?? run.rootSessionId;
    const entry = prepareLogEntry({
      id: `log-${clock.now()}-${Math.random().toString(36).slice(2, 6)}`,
      agentId: cronjobRunStreamId(runId),
      timestamp: clock.now(),
      kind: "error",
      ...logTextFields(message),
      ...(metadata ? { metadata } : {}),
    });
    appendRunLog(jobId, runId, sessionId, entry);
    eventHandler({ type: "log_entry", entry, jobId });
  }

  return {
    processNormalizedEvent,
    processesStopped,
    writeLog,
    writeLoginHintIfAuthNeeded,
    emitRunErrorEntry,
  };
}
