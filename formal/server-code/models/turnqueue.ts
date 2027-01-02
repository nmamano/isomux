// One agent's message queue and the release of its process: the real queue (server/message-queue.ts), the unsaved record, the open sends,
// the real session manager and turn runner, and the real text of the flush, cancel, stop, release and recovery functions of
// server/agent-manager.ts and server/agent-restore.ts (parts/turns.ts). The TLA+ original is formal/turns/Turns.tla.
// Left out: CutTold and NoFalseBlame (texts of notices, not of the queue), AskNeverOrphaned (its rule is in the asks model), the liveness
// rule EveryQueuedGetsTurn (nothingStuck takes its place: when the engine and all timers are done, no message waits and no flush hangs),
// tool calls, the watchdog, /clear, a gone session at resume, direct sends (a message to an
// idle agent that does not use the queue) and the retry of OpenCode's adapter.
// More than in Turns.tla: a process reports its session id after its start, an engine answers settleInputs in a step of its own, a closed
// process ends in a step of its own, writes fail, and the server dies between two writes of one step.
import { createSessionWake } from "../../../server/session-wake.ts";
import { deliveries } from "../stand-ins/message-log.ts";
import { createMessageQueue } from "../../../server/message-queue.ts";
import { SessionManager } from "../../../server/session-manager.ts";
import { configureAgentTurn } from "../../../server/agent-turn.ts";
import {
  recordUnsavedDelivery,
  unsavedItems,
} from "../../../server/unsaved-delivery.ts";
import { newFlushState } from "../../../server/queue-flush.ts";
import { createTurnQueue } from "part:turns";
import { STREAM_ENDED_MID_TURN } from "../../../server/backend-failure-text.ts";
import { disk } from "../stand-ins/fs.ts";

// The configuration.
const IN_PLACE: boolean = false; // the engine stops a turn in place (Codex, OpenCode); else the process is replaced (Claude)
const SEND_WAITS: boolean = false; // the engine takes an input in a step of its own; else at once
const TELLS: boolean = true; // the engine names its inputs and answers settleInputs
const LATE_ID: boolean = false; // a new process reports its session id in a step of its own
const LATE_CLOSE: boolean = false; // a closed process ends in a step of its own
const LATE_ANSWER: boolean = false; // the engine answers settleInputs in a step of its own
const MESSAGES: number = 2;
const CRASHES: number = 0;
const FAILED_WRITES: number = 0;
const FAILURES: number = 0; // engine failures
const STOPS: number = 0; // Stop and Send now
const CANCELS: number = 0;
const RELEASES: number = 0; // idle releases and environment changes
const BACKGROUND: boolean = false; // background work runs after a turn, until the engine's own turn; a release waits for it
const DESK_SHOWS: boolean = true; // the desk shows the engine's own turn (Claude); late activity of Codex does not move it
const EDITS: number = 0; // settings edits, which replace the process
const OWN_TURNS: number = 0; // turns that the engine starts by itself

type Name = "m1" | "m2" | "m3";
const NAMES: Name[] = ["m1", "m2", "m3"];
const A = "a";
const AGENTS = "/agents.json";

type Proc = {
  sid: string;
  reported: boolean;
  events: any[];
  wake: (() => void) | null;
  broken: boolean;
  closed: boolean;
  ended: boolean;
  send: {
    names: Name[];
    resolve: (r: any) => void;
    reject: (e: unknown) => void;
  } | null;
  turn: "none" | "owned" | "own";
  input: string; // the receipt of the last input that the process took
  names: Name[]; // its messages
  open: boolean; // the engine may still save them: not after the end of the turn, nor after its answer about them
  saved: boolean;
  question: { ids: string[]; resolve: (r: any) => void } | null;
};
let procs: Proc[] = [];
// What the engine saved: per session its inputs, and each save of a message.
let conversations: Record<string, string[]> = {};
let saves: Name[] = [];
let inputs = 0;

let up = true;
let counts = {
  made: 0,
  crashes: 0,
  failedWrites: 0,
  failures: 0,
  stops: 0,
  cancels: 0,
  releases: 0,
  edits: 0,
  ownTurns: 0,
};
let ids: Record<string, string> = {};
let acked: Name[] = [];
let cancelled: Name[] = [];
let stopped: Name[] = []; // a Stop ended the turn of these before the engine saved them (stopEnds)
let untold: Name[] = []; // an engine that cannot tell: a later turn end cleared them (cannotTell)
let twice: Name[] = []; // on the disk still waiting when the server died after the engine took them, or their removal failed (atLeastOnce)
// Both lists as one, each name once.
const both = (one: Name[], more: Name[]) =>
  NAMES.filter((name) => one.includes(name) || more.includes(name));
let unknownError = ""; // an error that no step of the model makes: a stand-in is missing
let releasedInTurn = false;
let closedBusy = false; // the process that closed last ran a turn, or owed a turn end
let sentAfterCancel = false;
let recovery: { run: () => void } | null = null;

let agents = new Map<string, any>();
let queue: any;
let turns: any;

const makeSession = (resume?: string): any => {
  const proc: Proc = {
    sid: resume ?? "s" + (procs.length + 1),
    reported: resume !== undefined || !LATE_ID,
    events:
      resume !== undefined || LATE_ID
        ? []
        : [{ kind: "system_init", sessionId: "s" + (procs.length + 1) }],
    wake: null,
    broken: false,
    closed: false,
    ended: false,
    send: null,
    turn: "none",
    input: "",
    names: [],
    open: false,
    saved: false,
    question: null,
  };
  procs = [...procs, proc];
  return {
    proc,
    // The same loop as the stream() of the adapters: the order of the promises matters.
    async *stream(): AsyncGenerator<any, void> {
      while (true) {
        while (proc.events.length > 0) {
          const [first, ...rest] = proc.events;
          proc.events = rest;
          yield first;
        }
        if (proc.broken) throw new Error("stream error");
        if (proc.ended) return;
        await new Promise<void>((resolve) => {
          proc.wake = resolve;
        });
      }
    },
    send: (text: string) =>
      new Promise((resolve, reject) => {
        proc.send = {
          names: NAMES.filter((name) => text.includes(name)),
          resolve,
          reject,
        };
        if (!SEND_WAITS) take(proc);
      }),
    ...(TELLS
      ? {
          settleInputs: (list: string[]) =>
            new Promise((resolve) => {
              proc.question = { ids: list, resolve };
              if (!LATE_ANSWER) answerOf(proc);
            }),
        }
      : {}),
    // Also while the engine has not answered the send yet (OpenCode). Both engines need the session id for it, and report it before.
    canAbortInPlace: () =>
      IN_PLACE &&
      proc.reported &&
      (proc.turn === "owned" || proc.send !== null),
    abort: () => {
      if (proc.turn === "owned" || proc.send !== null) {
        proc.turn = "none";
        proc.open = false;
        emitOf(proc, { kind: "turn_completed", status: "interrupted" });
      }
      return Promise.resolve();
    },
    close: () => {
      if (proc.closed) return;
      closedBusy =
        proc.turn !== "none" ||
        proc.send !== null ||
        proc.events.some((event) => event.kind === "turn_completed");
      proc.closed = true;
      proc.turn = "none";
      const open = proc.send;
      proc.send = null;
      open?.reject(new Error("session is closed"));
      const asked = proc.question;
      proc.question = null;
      asked?.resolve(null);
      if (!LATE_CLOSE) endOf(proc);
    },
  };
};
const wakeOf = (proc: Proc) => {
  const wake = proc.wake;
  proc.wake = null;
  wake?.();
};
const emitOf = (proc: Proc, event: any) => {
  proc.events = [...proc.events, event];
  wakeOf(proc);
};
const endOf = (proc: Proc) => {
  proc.ended = true;
  wakeOf(proc);
};
// The engine takes the input of the open send. It is a turn, unless a stop in place ended that turn before.
const take = (proc: Proc) => {
  const open = proc.send!;
  proc.send = null;
  inputs = inputs + 1;
  proc.input = "i" + inputs;
  proc.names = open.names;
  proc.saved = false;
  proc.open = true;
  if (managedTurn(proc)) proc.turn = "owned";
  if (open.names.some((name) => cancelled.includes(name)))
    sentAfterCancel = true;
  open.resolve({ taken: true, ...(TELLS ? { inputId: proc.input } : {}) });
};
const managedTurn = (proc: Proc) => {
  const sm = agents.get(A)?.sessionManager;
  return sm?.session?.proc === proc && sm.pendingTurn !== null;
};
const saveOf = (proc: Proc) => {
  if (proc.saved || proc.input === "") return;
  proc.saved = true;
  proc.open = false;
  conversations = {
    ...conversations,
    [proc.sid]: [...(conversations[proc.sid] ?? []), proc.input],
  };
  saves = [...saves, ...proc.names];
};
const answerOf = (proc: Proc) => {
  const asked = proc.question!;
  proc.question = null;
  proc.open = false;
  asked.resolve(
    new Set(
      asked.ids.filter((id) => (conversations[proc.sid] ?? []).includes(id)),
    ),
  );
};

const persistAll = () => {
  try {
    if (failing === "failAgents") throw new Error("EIO");
    if (disk.left === 0) throw new Error("dead");
    if (disk.left > 0) disk.left = disk.left - 1;
    disk.files = {
      ...disk.files,
      [AGENTS]: JSON.stringify({
        lastSessionId: agents.get(A).sessionManager.sessionId,
      }),
    };
    return true;
  } catch {
    return false;
  }
};
const backend = {
  toolBoundaryDelivery: false,
  engineTurns: true,
  inspectStoredSession: (sid: string) =>
    (conversations[sid] ?? []).length > 0 ? "durable" : "empty",
};
const nothing = () => {};
const updateAgent = (_id: string, changes: any) => {
  const managed = agents.get(A);
  if (managed) Object.assign(managed.info, changes);
  return [];
};
const onEvent = (_id: string, event: any) => {
  const managed = agents.get(A);
  if (event.kind === "system_init")
    turns.onSessionId(A, managed, event.sessionId);
  if (event.kind !== "turn_completed") return;
  const record = managed.unsavedDelivery;
  const waiting = unsavedItems(record).map((m: any) => m.text as Name);
  turns.onTurnEnd(A, event, false, false, false, () =>
    turns.updateState(A, "waiting_for_response"),
  );
  // The engine could not tell what it saved, and the turn end cleared the record.
  if (!TELLS && managed.unsavedDelivery !== record)
    untold = both(
      untold,
      waiting.filter((name) => !saves.includes(name)),
    );
};

// The office process: at its start, and again after it died.
const start = () => {
  agents = new Map();
  recovery = null;
  queue = createMessageQueue({
    agents,
    deliveries,
    getBackend: () => backend,
    emit: nothing,
    addLogEntry: nothing,
    buildUserMeta: () => undefined,
    getCurrentSessionId: () => null,
    timeZoneOf: () => "UTC",
    maybeFillTopic: nothing,
    resumeIdOrDrop: (id: string, managed: any) =>
      turns.resumeIdOrDrop(id, managed),
    enqueueCapRefusal: () => null,
    requestFlush: (id: string, label: string) => turns.requestFlush(id, label),
    sendNow: (id: string, cause: string) => turns.sendNow(id, cause),
    releaseBackendHold: (id: string, managed: any) =>
      turns.releaseBackendHold(id, managed),
    claimAutoResume: (id: string, managed: any, sid: string | null) =>
      turns.claimAutoResume(id, managed, sid),
    memberPackOf: () => undefined,
    killedSenderIdentity: () => null,
    managerRoomsOf: () => undefined,
    recordHeardFrom: nothing,
    senderMemberReachesRoom: () => true,
    settleClock: () => ({ setTimeout: () => 0, clearTimeout: nothing }),
  } as never);
  turns = createTurnQueue({
    ...queue,
    agents,
    // The shared card of an OpenCode outage (deps.openCodeOutages) is not here: the agent is a Claude agent.
    deps: {},
    getBackend: () => backend,
    officeState: { updateAgent },
    // A step of its own runs it (recover).
    afterStopShows: (_clock: unknown, run: () => void) => {
      recovery = { run };
      return nothing;
    },
    deathClock: null,
    folderAfterFailedTurn: async () => ({ problem: null, line: null }),
    failureOnMove: () => null,
    setTimeout: () => 0,
    clearTimeout: nothing,
    persistAll,
    managerStopped: false,
    isServerStopping: () => false,
    createSession: (_managed: any, sid?: string) => makeSession(sid),
    // resume() of the same session: a new process on it, then the move out of error.
    resume: async (_id: string, sid: string) => {
      const managed = agents.get(A);
      await managed.sessionManager.replaceWith(managed, sid);
      if (agents.get(A) === managed)
        turns.updateState(A, "waiting_for_response");
    },
    recoverOwnedSession: async () => {},
    alignAccount: () => null,
    signedOutProvider: () => null,
    modelUnset: () => false,
    mcpWaitOf: () => null,
    handoffWaiting: () => false,
    denyPendingPermission: async () => "none",
    // Only a flush wakes the process: a call of the member does not.
    sessionWake: createSessionWake({
      createSession: (_managed: any, sid: string) => makeSession(sid),
      wakeMessage: () => ({ note: null, log: null }),
      lastEntry: () => undefined,
      addSystemEntry: nothing,
    } as never),
    noteTurnStopped: nothing,
    // What the log of outside messages gets at a turn end.
    deliveries,
    endDeliveries: nothing,
    endKind: "completed",
    engineWorked: false,
    turnHadOutput: () => false,
    flushRuns: { get: () => 0, set: nothing },
    autoHandoffGateHits: { get: () => 0, set: nothing },
    sampleWaitMs: 0,
    consumerDrainTimeoutMs: 0,
    HOT_ABORT_TIMEOUT_MS: 0,
    demoteCount: 0,
    queueMemberIds: () => [],
    buildSessionEnv: () => ({}),
    sessionGoneAtResume: () => false,
    queuedItemCapped: () => false,
    addLogEntry: nothing,
    addCallerFailureEntry: (_id: string, _managed: any, err: any) => {
      if (
        ![
          "refused",
          "stream error",
          "the process ended",
          "session is closed",
        ].includes(err.message) &&
        err.message !== STREAM_ENDED_MID_TURN
      )
        unknownError = String(err.message);
    },
    cancelWaitingHandoff: nothing,
    checkMemberFolder: nothing,
    dropLimitResume: nothing,
    emit: nothing,
    logUsageHeadsUp: nothing,
    noteUnresumableSession: nothing,
    resetChat: nothing,
    logCache: new Map(),
    resetContextUsage: nothing,
    scheduleTurnRecordClear: nothing,
    summarizeEndedSession: nothing,
    syncPendingPrompt: nothing,
    stopConnectorRereads: nothing,
    recordTurnStart: nothing,
    lateToolCallOpen: () => false, // true only on an engine that starts no turns of its own; here engineTurns is true
    endEngineTurnWait: nothing,
  });
  configureAgentTurn({
    beginTurn: turns.beginTurn,
    createTurnDeferred: (managed: any) =>
      managed.sessionManager.createTurnDeferred(),
    signedOutProvider: () => null,
    noteUntakenBackground: nothing,
    contextNoticeSampleWaitMs: 0,
    renderSettingsNotice: () => "",
    logSettingsNotice: nothing,
    logUsageHeadsUp: nothing,
    recordUnsavedDelivery: (
      managed: any,
      items: any,
      persist: boolean,
      inputId: string | null,
    ) => {
      if (recordUnsavedDelivery(managed, items, inputId) && persist)
        queue.persistQueueState(A, managed);
    },
  } as never);
  // The stored record of the agent, as restoreOrReviveAgent reads it.
  const { p, persisted } = turns.conversationAtBoot({
    id: A,
    lastSessionId: JSON.parse(disk.files[AGENTS] ?? '{"lastSessionId":null}')
      .lastSessionId,
  });
  const { lastSessionId } = p;
  const state =
    lastSessionId === null ? null : backend.inspectStoredSession(lastSessionId);
  const resumeId = state === "durable" ? lastSessionId : null;
  const sessionManager = new SessionManager<any>(
    A,
    {
      updateAgent,
      emit: nothing,
      isStillManaged: (host: any) => agents.get(A) === host,
      createSession: (_host: any, sid?: string) => makeSession(sid),
      processNormalizedEvent: onEvent,
      addLogEntry: nothing,
      diagnoseProcessExitHints: () => null,
      authNeededThisTurn: () => false,
      updateState: (id: string, next: any) => turns.updateState(id, next),
      requestFlush: (id: string, label: string) =>
        turns.requestFlush(id, label),
      // Right after the close, in the same call, with the reason in the slot: a release now, or one that waited.
      released: (host: any) => {
        if (
          closedBusy &&
          ["idle", "env"].includes(host.sessionManager.releasedReason)
        )
          releasedInTurn = true;
        closedBusy = false;
      },
      getConsumerDrainTimeoutMs: () => 0,
      logger: { warn: nothing, error: nothing },
    } as never,
    resumeId,
    resumeId === null ? "fresh" : "boot",
  );
  const managed: any = {
    info: {
      id: A,
      name: A,
      state: "idle",
      roomId: "r",
      userId: "o",
      agentType: "claude",
      turnMemberIds: [],
      dormant: true,
      sessionSwapping: false,
      capabilities: { autoHandoff: false },
    },
    sessionManager,
    messageQueue: [],
    untakenSends: new Set(),
    attempts: new Set(),
    stall: { kind: "none" },
    autoResumeInProgress: false,
    failedTurnRecovery: { kind: "none" },
    flush: newFlushState(),
    queueDedupe: new Map(),
    recentSteers: [],
    unsavedDelivery: null,
    contextGen: 0,
    contextSampleInFlight: null,
    contextUsage: null,
    firedAgentThresholds: new Set(),
    toolCallTimestamps: new Map(),
    turnFlags: { failureLines: [] },
    turnStartedAt: 0,
    lastActiveAt: 0,
    engineTurn: null,
    engineTurnAwaitedUntil: 0,
    autoHandoffPhase: null,
    memoryNotice: null,
    wakeNotice: null,
    signInNotice: null,
    stopNotice: null,
    settingsNotice: null,
    autoHandoffNotice: null,
    lastReplyNotice: null,
    pendingResume: false,
    pendingModelPick: false,
    pendingEffortPick: false,
    pendingPermission: null,
    pendingInteraction: null,
    freeModelResend: null,
    freeModelRetryTurn: false,
  };
  turns.onRestore(
    p,
    persisted,
    managed,
    resumeId,
    state !== null && state !== "durable" ? state : null,
    [],
  );
  // The boot replay (restoreAgents).
  if (managed.messageQueue.length > 0 || managed.unsavedDelivery)
    turns.requestFlush(A, "boot-replay");
};
start();

const bound = (): Proc | undefined =>
  agents.get(A)?.sessionManager.session?.proc;
const inQueue = (): Name[] =>
  agents.get(A).messageQueue.map((m: any) => m.text);
const inRecord = (): Name[] =>
  unsavedItems(agents.get(A).unsavedDelivery).map((m: any) => m.text);
const stored = (): any =>
  JSON.parse(
    disk.files[
      Object.keys(disk.files).find((path) =>
        path.endsWith("message-queues.json"),
      ) ?? ""
    ] ?? "{}",
  )[A] ?? {};
const storedNames = (): Name[] =>
  [...(stored().queue ?? []), ...(stored().unsaved?.items ?? [])].map(
    (m: any) => m.text,
  );
const die_ = () => {
  counts = { ...counts, crashes: counts.crashes + 1 };
  up = false;
  disk.left = -1;
  // Each process dies with the server; what the engine saved stays.
  twice = both(
    twice,
    (stored().queue ?? [])
      .map((m: any) => m.text)
      .filter((name: Name) => saves.includes(name)),
  );
  agents = new Map();
  procs = procs.map((proc) => ({
    ...proc,
    events: [],
    wake: null,
    send: null,
    question: null,
    closed: true,
    ended: true,
    turn: "none",
  }));
  recovery = null;
};
// How the writes of a step go: all work, those of one file fail, or the server dies before its first or its second write.
type Writes = "work" | "failQueue" | "failAgents" | "dieFirst" | "dieSecond";
let failing: Writes = "work";
const withWrites = async (writes: Writes, step: () => void) => {
  if (writes === "failQueue" || writes === "failAgents") {
    if (counts.failedWrites === FAILED_WRITES) return;
    const before = JSON.stringify([disk.files, inQueue(), inRecord()]);
    failing = writes;
    disk.failWrite = writes === "failQueue";
    step();
    await settled();
    failing = "work";
    disk.failWrite = false;
    if (JSON.stringify([disk.files, inQueue(), inRecord()]) !== before)
      counts = { ...counts, failedWrites: counts.failedWrites + 1 };
    // A removal that was not written comes back at a restart.
    twice = both(
      twice,
      storedNames().filter(
        (name) =>
          saves.includes(name) ||
          procs.some((proc) => proc.names.includes(name)),
      ),
    );
    return;
  }
  if (writes === "work") return step();
  if (counts.crashes === CRASHES) return;
  disk.left = writes === "dieFirst" ? 0 : 1;
  step();
  await settled();
  die_();
};
// The real code runs until it waits for the engine, a timer or a member.
const settled = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

export const send = (writes: Writes) => {
  if (!up || counts.made === MESSAGES) return;
  return withWrites(writes, () => {
    const name = NAMES[counts.made];
    counts = { ...counts, made: counts.made + 1 };
    const result = queue.enqueueMessage(A, {
      sender: { kind: "user", username: "u" },
      text: name,
    });
    if (result.ok && disk.left !== 0) {
      acked = [...acked, name];
      ids = { ...ids, [name]: result.messageId };
    }
  });
};
export const cancel = (name: Name, writes: "work" | "failQueue") => {
  if (
    !up ||
    counts.cancels === CANCELS ||
    !acked.includes(name) ||
    cancelled.includes(name)
  )
    return;
  if (!agents.get(A).messageQueue.some((m: any) => m.id === ids[name])) return;
  return withWrites(writes, () => {
    if (!turns.cancelQueued(A, ids[name]).ok) return;
    counts = { ...counts, cancels: counts.cancels + 1 };
    cancelled = [...cancelled, name];
  });
};
// Steps of the engine.
// "dieSaved": the server dies before its first write, and the engine has saved the input already.
export const takeInput = (writes: Writes | "dieSaved") => {
  const proc = bound() ?? procs.find((one) => one.send !== null);
  if (
    !up ||
    !proc ||
    proc.send === null ||
    ((IN_PLACE || writes === "dieSaved") && !proc.reported)
  )
    return;
  if (writes === "dieSaved")
    return withWrites("dieFirst", () => {
      take(proc);
      saveOf(proc);
    });
  return withWrites(writes, () => take(proc));
};
export const reportId = (writes: Writes) => {
  const proc = bound();
  if (!up || !proc || proc.reported || proc.ended) return;
  return withWrites(writes, () => {
    proc.reported = true;
    emitOf(proc, { kind: "system_init", sessionId: proc.sid });
  });
};
// Not after a close: the process then ends with nothing more written.
export const saveInput = () => {
  const proc = bound();
  if (up && proc && !proc.ended && proc.reported && proc.open && !proc.saved)
    saveOf(proc);
};
export const endTurn = (writes: Writes) => {
  const proc = bound();
  if (!up || !proc || !proc.reported || proc.turn === "none") return;
  return withWrites(writes, () => {
    if (proc.turn === "owned") saveOf(proc);
    else agents.get(A).engineTurn = null; // trackEngineTurn
    const own = proc.turn === "own";
    proc.turn = "none";
    emitOf(proc, { kind: "turn_completed", status: "completed" });
    // trackEngineTurn: the end of the engine's own turn releases a process that an environment change marked.
    const managed = agents.get(A);
    if (own && managed.sessionManager.envStale)
      void Promise.resolve().then(() => {
        if (queue.isQueueIdleState(managed.info.state)) turns.releaseForEnv(A);
      });
  });
};
export const failTurn = async (how: "error" | "end" | "refuse") => {
  const proc = bound();
  if (!up || !proc || proc.ended || counts.failures === FAILURES) return;
  if (
    how === "refuse"
      ? proc.send === null
      : how === "error"
        ? proc.turn !== "owned"
        : proc.send !== null && !managedTurn(proc)
  )
    return;
  counts = { ...counts, failures: counts.failures + 1 };
  if (how === "refuse") {
    const open = proc.send!;
    proc.send = null;
    // After a stop in place an adapter does not fail the send: it answers that the engine did not take it (SendLost).
    if (managedTurn(proc)) open.reject(new Error("refused"));
    else open.resolve({ taken: false });
    return;
  }
  proc.turn = "none";
  if (how === "end") {
    // The order of the adapters: the stream ends, and then the open send fails (Codex reports a failed turn in between).
    const open = proc.send;
    proc.send = null;
    endOf(proc);
    await settled();
    open?.reject(new Error("the process ended"));
    return;
  }
  proc.broken = true;
  endOf(proc);
};
// Background work ended: Claude starts a turn by itself. The desk shows it busy (trackEngineTurn, processNormalizedEvent).
export const background = () => {
  const managed = agents.get(A);
  if (
    !up ||
    !BACKGROUND ||
    !bound() ||
    counts.ownTurns === OWN_TURNS ||
    managed.info.state !== "waiting_for_response" ||
    managed.info.backgroundTasks ||
    managed.flush.running
  )
    return;
  managed.info.backgroundTasks = [{ id: "b" }];
};
export const ownTurn = () => {
  const proc = bound();
  const managed = agents.get(A);
  if (
    !up ||
    !proc ||
    counts.ownTurns === OWN_TURNS ||
    proc.turn !== "none" ||
    proc.send !== null ||
    proc.ended
  )
    return;
  if (
    managed.info.state !== "waiting_for_response" ||
    managed.sessionManager.pendingTurn ||
    managed.flush.running ||
    !(conversations[proc.sid] ?? []).length
  )
    return;
  if (BACKGROUND && !managed.info.backgroundTasks) return;
  counts = { ...counts, ownTurns: counts.ownTurns + 1 };
  managed.info.backgroundTasks = null;
  proc.turn = "own";
  managed.engineTurn = {
    startedAt: 1,
    lastEventAt: 1e15,
    openTools: new Set(["t"]),
  }; // never older than the hold, also by the real clock of a walk
  if (DESK_SHOWS) turns.updateState(A, "thinking");
};
export const answer = () => {
  const proc = procs.find((one) => one.question !== null);
  if (up && proc) answerOf(proc);
};
export const processEnds = () => {
  const proc = procs.find((one) => one.closed && !one.ended);
  if (up && proc) endOf(proc);
};
// Steps of members and of the office.
export const stop = (kind: "stop" | "now") => {
  if (!up || counts.stops === STOPS) return;
  const managed = agents.get(A);
  const proc = bound();
  if (
    managed.info.state !== "thinking" ||
    (kind === "now" && managed.messageQueue.length === 0)
  )
    return;
  counts = { ...counts, stops: counts.stops + 1 };
  // A Stop gives up what its turn did not save.
  if (kind === "stop" && proc)
    stopped = both(stopped, [
      ...(proc.send?.names ?? []),
      ...(proc.turn === "owned" && !proc.saved ? proc.names : []),
    ]);
  if (kind === "stop") void turns.abort(A);
  else turns.sendNow(A, "member_send_now");
};
export const release = (why: "idle" | "env") => {
  if (!up || counts.releases === RELEASES) return;
  const managed = agents.get(A);
  const proc = bound();
  if (!proc) return;
  if (why === "env") {
    counts = { ...counts, releases: counts.releases + 1 };
    managed.sessionManager.markEnvStale();
    if (managed.info.state !== "thinking") turns.releaseForEnv(A); // the callers ask only an idle agent
  } else {
    if (!turns.canDemote(managed)) return;
    counts = { ...counts, releases: counts.releases + 1 };
    void turns.demoteToLazy(A);
  }
};
// A settings edit (editAgent): the same two calls.
export const edit = () => {
  if (!up || counts.edits === EDITS || !bound()) return;
  counts = { ...counts, edits: counts.edits + 1 };
  const managed = agents.get(A);
  void managed.sessionManager.replaceWith(
    managed,
    turns.resumeIdOrDrop(A, managed),
    "settings",
  );
};
export const recover = () => {
  if (!up || !recovery) return;
  const due = recovery;
  recovery = null;
  due.run();
};
export const crash = () => {
  if (up && counts.crashes < CRASHES) die_();
};
export const boot = () => {
  if (up) return;
  up = true;
  start();
};

const excused = (name: Name) => stopped.includes(name) || untold.includes(name);
export const noLoss = (): boolean =>
  acked.every(
    (name) =>
      cancelled.includes(name) ||
      saves.includes(name) ||
      excused(name) ||
      (up ? [...inQueue(), ...inRecord()] : storedNames()).includes(name),
  );
export const noDuplicate = (): boolean =>
  NAMES.every(
    (name) =>
      twice.includes(name) || saves.filter((one) => one === name).length <= 1,
  );
export const standInsComplete = (): boolean => unknownError === "";
export const releaseOnlyWhenQuiet = (): boolean => !releasedInTurn;
export const cancelHonest = (): boolean => !sentAfterCancel;
export const noIdleStall = (): boolean => {
  if (!up) return true;
  const managed = agents.get(A);
  const { state } = managed.info;
  return !(
    (state === "idle" || state === "waiting_for_response") &&
    managed.messageQueue.length > 0 &&
    !managed.flush.running &&
    !managed.sessionManager.swapping
  );
};
// Nothing more comes by itself: no process works, no answer is due and no timer runs.
const quiet = () =>
  up &&
  !recovery &&
  procs.every(
    (one) =>
      one.turn === "none" &&
      one.send === null &&
      one.question === null &&
      (one.ended || !one.closed) &&
      (one.reported || one.ended),
  );
export const nothingStuck = (): boolean => {
  if (!quiet()) return true;
  const managed = agents.get(A);
  if (
    managed.flush.running ||
    managed.info.state === "thinking" ||
    managed.sessionManager.pendingTurn
  )
    return false;
  // After a second failure in a row the agent waits in error for a new message, by design.
  if (managed.info.state === "error")
    return (
      managed.failedTurnRecovery.kind !== "none" ||
      (managed.messageQueue.length === 0 &&
        (!TELLS || inRecord().every((name) => saves.includes(name))))
    );
  return managed.messageQueue.length === 0;
};
