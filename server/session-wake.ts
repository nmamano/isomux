// Starts a released agent's process again on its stored conversation (task
// b8ae3a53): for the queue flush, and early for a member's call, so that the
// first words of the call do not wait for the start.

import type { LogEntry } from "../shared/types.ts";
import { errMessage } from "../shared/errors.ts";
import { msg, type LogText } from "../shared/i18n/log-message.ts";
import type { BackendSession } from "./backends/types.ts";
import { inMultiStepFlow, type ManagedAgent } from "./internal-types.ts";
import { flushRunning, queueHeld } from "./queue-flush.ts";
import type { SafeId } from "./safe-id.ts";
import type { DormantReason } from "./session-manager.ts";

export interface SessionWakeDeps {
  agent(agentId: string): ManagedAgent | undefined;
  createSession(managed: ManagedAgent, sessionId: SafeId): BackendSession;
  wakeMessage(
    managed: ManagedAgent,
    reason: DormantReason,
    sessionId: SafeId,
  ): { log: LogText; note: string | null; restartLog?: LogText | null };
  // The last entry of the agent's chat.
  lastEntry(agentId: string): LogEntry | undefined;
  addSystemEntry(agentId: string, text: LogText): void;
  // For wakeForCall only.
  stateIsIdle(managed: ManagedAgent): boolean;
  restartWakeWaits(agentId: string, managed: ManagedAgent): boolean;
  signedOut(managed: ManagedAgent): boolean;
  modelUnset(managed: ManagedAgent): boolean;
  mcpWaitOf(managed: ManagedAgent): Promise<void> | null;
  alignAccount(
    agentId: string,
    managed: ManagedAgent,
  ): Promise<"same" | "switched" | "failed"> | null;
  resumableId(managed: ManagedAgent): SafeId | null;
}

export interface SessionWake {
  // Installs a session on the stored conversation, with the chat's lines and
  // the agent's note about it. Throws when the session cannot be created.
  resumeStored: (
    agentId: string,
    managed: ManagedAgent,
    sessionId: SafeId,
  ) => void;
  // Starts a released agent that is at rest, with no turn. Returns at once and
  // never throws: when nothing starts, the first message does it.
  wakeForCall: (agentId: string) => void;
}

export function createSessionWake(deps: SessionWakeDeps): SessionWake {
  function resumeStored(
    agentId: string,
    managed: ManagedAgent,
    sessionId: SafeId,
  ): void {
    // Read before installSession clears them: a clean wake (idle release or
    // restart) gets an accurate calm message; only a genuine unexpected death
    // gets the alarming one.
    const wasDormant = managed.info.dormant ?? false;
    const reason = managed.sessionManager.releasedReason;
    managed.sessionManager.installSession(
      managed,
      deps.createSession(managed, sessionId),
    );
    // The restart wake's own line follows in this flush: the member reads that
    // one line for the restart (task 51c187f4).
    const restartWake =
      wasDormant &&
      reason === "boot" &&
      managed.messageQueue.some((m) => m.restartWake);
    // If the prior session died owing a response, mark the gap. Parity with
    // the SDK's lazy synthetic placeholder injected at this moment. Not for a
    // message in this queue that the chat shows already: no response to it had
    // started.
    if (
      !restartWake &&
      needsInterruptionMarker(deps.lastEntry(agentId)) &&
      !managed.messageQueue.some((m) => m.echoed)
    )
      deps.addSystemEntry(agentId, msg("systemEntries.previousInterrupted"));
    if (!wasDormant) {
      deps.addSystemEntry(
        agentId,
        msg("systemEntries.wake.resumedBeforeFlush"),
      );
      return;
    }
    const wake = deps.wakeMessage(managed, reason, sessionId);
    // The next send carries it to the agent.
    managed.wakeNotice = joinWakeNotes(managed.wakeNotice, wake.note);
    const line = restartWake ? (wake.restartLog ?? null) : wake.log;
    if (line) deps.addSystemEntry(agentId, line);
  }

  // The conversation to start now for a call, or null: there is nothing to
  // start, or something else decides when the agent starts.
  function resumableForCall(
    agentId: string,
    managed: ManagedAgent,
  ): SafeId | null {
    const sm = managed.sessionManager;
    const reason = sm.releasedReason;
    if (
      deps.agent(agentId) !== managed ||
      sm.session ||
      sm.swapping ||
      // Not a blank conversation, and not an engine that died: the first
      // message says what the death cut.
      !(reason === "idle" || reason === "boot" || reason === "env") ||
      !deps.stateIsIdle(managed) ||
      sm.pendingTurn ||
      sm.abortPromise ||
      inMultiStepFlow(managed) ||
      flushRunning(managed) ||
      queueHeld(managed) ||
      managed.messageQueue.length > 0 ||
      deps.restartWakeWaits(agentId, managed) ||
      deps.signedOut(managed) ||
      deps.modelUnset(managed)
    )
      return null;
    return deps.resumableId(managed);
  }

  async function startForCall(agentId: string): Promise<void> {
    const managed = deps.agent(agentId);
    if (!managed || !resumableForCall(agentId, managed)) return;
    // In the order of flushQueue. Words that come during this wait go in the
    // queue, and their flush starts the session.
    const mcpWait = deps.mcpWaitOf(managed);
    if (mcpWait) {
      await mcpWait;
      if (!resumableForCall(agentId, managed)) return;
    }
    const accountCheck = deps.alignAccount(agentId, managed);
    if (accountCheck && (await accountCheck) === "failed") return;
    // Again: a message, a new conversation or a second call can have come
    // during the check. No await from here to the install.
    const sessionId = resumableForCall(agentId, managed);
    if (!sessionId) return;
    resumeStored(agentId, managed, sessionId);
    managed.sessionManager.session?.startEarly?.();
  }

  return {
    resumeStored,
    wakeForCall(agentId) {
      startForCall(agentId).catch((err: unknown) =>
        console.warn(
          `[voice] ${agentId}: no early start for a call:`,
          errMessage(err),
        ),
      );
    },
  };
}

// Whether the chat ends with a message that got no answer.
export function needsInterruptionMarker(
  tail: Pick<LogEntry, "kind"> | undefined,
): boolean {
  return tail?.kind === "user_message";
}

// The wake notice (ManagedAgent.wakeNotice) with one more note: a note that no
// turn has carried yet stays.
export function joinWakeNotes(
  waiting: string | null,
  note: string | null,
): string | null {
  if (!waiting || !note) return waiting || note;
  if (waiting.includes(note)) return waiting;
  return note.includes(waiting) ? note : `${waiting}\n${note}`;
}
