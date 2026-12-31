// The cron runs that are live in memory, one slot per run id: a follow-up or
// an edit claims its run while its resume starts, and an owner holds it while
// it runs. An ended run has no slot; its row carries how and when it ended
// (cronjob-run-state.ts).
import type {
  AgentBackendType,
  CronjobRun,
  LogEntry,
} from "../shared/types.ts";
import type { LogText } from "../shared/i18n/log-message.ts";
import type { BackendSession, TurnOutage } from "./backends/types.ts";
import type { FallbackAccount, FallbackStop } from "./provider-fallback.ts";

// A session turn that holds its run (a first turn, a follow-up or an edit).
export interface SessionRun {
  // The process guard stopped the run's processes (process-guard.ts).
  processesStopped?: { at: number; line: LogText };
  // Stops the turn, then closes the session (cronjob-host-hold.ts). A run
  // that is stopped from outside sets stopTurn before its end; any other end
  // closes the session.
  stop: () => void;
  stopTurn?: true;
  kind: "session";
  jobId: string;
  runId: string;
  streamId: string;
  agentType: AgentBackendType;
  session: BackendSession;
  sessionId: string | null;
  rootSessionId: string;
  launchedClaudeConfigDir?: string;
  // A Claude run: the member whose host holds its session's env file
  // (engine-env.ts claudeEnvFilePath, keyed by streamId); null for the
  // office. The run's end removes the file.
  claudeEnvOwner?: string | null;
  consumerPromise: Promise<void>;
  hardTimeoutTimer: ReturnType<typeof setTimeout> | null;
  // The hard timeout gave back the turn's wait for the shared server.
  waitGivenBack?: true;
  lastAssistantText: string;
  trigger: CronjobRun["trigger"];
  // Buffer entries created before system_init assigns a sessionId. Without
  // this, pre-init errors (e.g. "Failed to send prompt") get broadcast to
  // clients but never persisted to disk, so they vanish on reload.
  pendingEntries: LogEntry[];
  // Per-turn tool-call start timestamps, keyed by toolUseId. Used to compute
  // duration_ms on the matching tool_result event when the backend itself
  // doesn't emit a durationMs.
  toolCallTimestamps: Map<string, number>;
  // What the turn is for its run (CronjobRun.turn). The end of a follow-up
  // turn is not the run's own end.
  turn: NonNullable<CronjobRun["turn"]>;
  // The hard timeout of this turn: less than a run's limit after a cut.
  limitMs: number;
  // Set when this activation runs an edited message's turn (editRunMessage):
  // every error entry of the turn keeps the edited text (FAILED_EDIT_TEXT_KEY),
  // so a turn that fails late still offers the text back.
  failedEditText?: string;
  // The backend sent auth_needed in this activation: its end writes the
  // login hint.
  authNeeded?: boolean;
  // A usage limit stopped this activation's turn (usage_limit_stop with a
  // reset time): the run ends failed with this line, whatever the turn
  // status says.
  usageLimitReason?: LogText;
  // That stop, also one with no reset time (the engine's own error is then
  // the run's reason): read at the run's end (recordLimitStop).
  limitStop?: FallbackStop;
  // When this activation started, and the model it runs on.
  activatedAt: number;
  model: string;
  // The cause of its failure that others can share (turn_completed.outage).
  outage?: TurnOutage;
  // The account the session started on: whose limit stopped it.
  account: FallbackAccount | null;
}

// A send to a job's agent target that holds its run while it is in flight.
export interface DeliveryRun {
  kind: "delivery";
  jobId: string;
  runId: string;
}

// A command job's run (cron-agent-fire.ts) from the start of its command to
// the end of its send. Like a session turn, a scheduled one makes the job's
// next slot a skip.
export interface CommandRun {
  kind: "command";
  jobId: string;
  runId: string;
  trigger: CronjobRun["trigger"];
  // Its command was started: a run that is stopped ends with it.
  started?: true;
  // Why the command was stopped: the run fails with this.
  stopped?: LogText;
}

// A session job's run that waits between its record and its session start
// (cronjob-manager.ts, startAfterChecks): an isolated member's for the checks
// through their host, an office run for the first token of its MCP servers. Also
// a run that a restart cut, from the boot until it goes on.
// Like a session turn, a scheduled one makes the job's next slot a skip, and a
// send or an edit into it is busy.
export interface PreparingRun {
  kind: "preparing";
  jobId: string;
  runId: string;
  trigger: CronjobRun["trigger"];
}

export type RunOwner = SessionRun | DeliveryRun | CommandRun | PreparingRun;

type RunSlot = { kind: "starting" } | { kind: "running"; owner: RunOwner };

export function createRunSlots() {
  const slots = new Map<string, RunSlot>();

  // Whether `owner` still holds its run. Identity, not presence: a late event
  // of a replaced owner must not act for the owner that took its slot
  // (task 44872c41).
  function owns(owner: RunOwner): boolean {
    const slot = slots.get(owner.runId);
    return slot?.kind === "running" && slot.owner === owner;
  }

  // The session turn that holds `runId`, if any. A send to an agent has no
  // session, transcript tools or weight on the schedule's next slot.
  function sessionOwner(runId: string): SessionRun | null {
    const slot = slots.get(runId);
    return slot?.kind === "running" && slot.owner.kind === "session"
      ? slot.owner
      : null;
  }

  return {
    owns,
    sessionOwner,
    sessionOwners(): SessionRun[] {
      return [...slots.keys()]
        .map(sessionOwner)
        .filter((a): a is SessionRun => a !== null);
    },
    // The live runs of job `jobId`.
    ownersOf(jobId: string): RunOwner[] {
      const found: RunOwner[] = [];
      for (const slot of slots.values())
        if (slot.kind === "running" && slot.owner.jobId === jobId)
          found.push(slot.owner);
      return found;
    },
    // Whether a scheduled session turn or command of job `jobId` still runs,
    // or a scheduled run of it prepares its start. A send to an agent never
    // counts.
    scheduledInFlight(jobId: string): boolean {
      for (const slot of slots.values()) {
        if (slot.kind !== "running" || slot.owner.kind === "delivery") continue;
        if (slot.owner.jobId === jobId && slot.owner.trigger === "scheduled")
          return true;
      }
      return false;
    },
    // A follow-up or an edit may start only on a run with no slot.
    busy: (runId: string): boolean => slots.has(runId),
    // Claimed synchronously, before the first await: without it, a second
    // concurrent send/edit for the same run would pass the busy check during
    // the awaits in editRunMessage (getSessionMessages → forkSession), fork
    // twice, and overwrite the first one's owner.
    claim(runId: string): RunSlot {
      const claim: RunSlot = { kind: "starting" };
      slots.set(runId, claim);
      return claim;
    },
    // Releases a claim that no owner replaced.
    release(runId: string, claim: RunSlot): void {
      if (slots.get(runId) === claim) slots.delete(runId);
    },
    hold(owner: RunOwner): void {
      slots.set(owner.runId, { kind: "running", owner });
    },
    // Drops the slot `owner` holds; false when it holds none.
    drop(owner: RunOwner): boolean {
      if (!owns(owner)) return false;
      slots.delete(owner.runId);
      return true;
    },
  };
}

export type RunSlots = ReturnType<typeof createRunSlots>;
