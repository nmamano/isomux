// The resume after a usage limit: the real state machine of server/handoff-and-wake.ts on the real message queue of server/message-queue.ts,
// with a stop between any two writes and failed saves. The TLA+ original is formal/schedules/Messages.tla, MsgResume and MsgResumeSave.
import { createHandoffAndWake } from "../../../server/handoff-and-wake.ts";
import { deliveries } from "../stand-ins/message-log.ts";
import { createMessageQueue } from "../../../server/message-queue.ts";
import { newFlushState } from "../../../server/queue-flush.ts";
import { mintAgentToken } from "../../../server/identity/tokens.ts";
import { disk } from "../stand-ins/fs.ts";

// The configuration.
const LAST: number = 4;
const ARMS: number = 2;
const CHANGES: number = 2;
const CRASHES: number = 1;
const FAILED_SAVES: number = 0;

const STEP = 600_000; // one step of the clock, longer than every retry
const AGENTS = "/agents.json";
type Receiver = "idle" | "stopped" | "thinking";

let now = 1;
let up = true;
let enabled = true;
let killed = false;
let state: Receiver = "idle";
let arms = 0;
let changes = 0;
let crashes = 0;
let failures = 0;
let timers: { at: number; run: () => void }[] = [];
// What happened, per due time.
let sent: Record<string, number> = {};
let dropped: number[] = [];
let late = false;

const time = () => now * STEP + STEP - 1;
let agents = new Map<string, any>();
let queue: ReturnType<typeof createMessageQueue>;
let wake: ReturnType<typeof createHandoffAndWake>;

const persistAll = () => {
  try {
    const rows = [...agents.values()].map((managed) => ({
      id: managed.info.id,
      limitResumeAt: managed.limitResumeAt,
    }));
    if (failAgents) throw new Error("EIO");
    if (disk.left === 0) throw new Error("dead");
    if (disk.left > 0) disk.left = disk.left - 1;
    disk.files = { ...disk.files, [AGENTS]: JSON.stringify(rows) };
    return true;
  } catch {
    return false;
  }
};
let failAgents = false;

const boot_ = () => {
  agents = new Map();
  timers = [];
  queue = createMessageQueue({
    agents,
    deliveries,
    getBackend: () => ({}),
    emit: () => {},
    addLogEntry: () => {},
    buildUserMeta: () => undefined,
    getCurrentSessionId: () => "session",
    timeZoneOf: () => "UTC",
    maybeFillTopic: () => {},
    resumeIdOrDrop: () => null,
    enqueueCapRefusal: () => null,
    requestFlush: (id: string) => {
      const managed = agents.get(id);
      managed.messageQueue = [];
      queue.persistQueueState(id, managed);
    },
    sendNow: () => ({}),
    releaseBackendHold: () => {},
    claimAutoResume: () => {},
    memberPackOf: () => undefined,
    killedSenderIdentity: () => null,
    managerRoomsOf: () => undefined,
    recordHeardFrom: () => {},
    senderMemberReachesRoom: () => true,
    settleClock: () => ({ setTimeout: () => 0, clearTimeout: () => {} }),
  } as never);
  wake = createHandoffAndWake({
    agents,
    limitResumeClock: {
      now: time,
      setTimeout: (run: () => void, ms: number) => {
        const timer = { at: time() + ms, run };
        timers = [...timers, timer];
        return timer;
      },
      clearTimeout: (timer: unknown) => {
        timers = timers.filter((other) => other !== timer);
      },
    },
    limitResumeEnabled: () => enabled,
    persistAll,
    checkDeliveries: () => {},
    signedOutProvider: () => null,
    getAgentDisplay: (id: string) =>
      agents.has(id) ? { name: id, roomName: "room" } : null,
    enqueueMessage: (id: string, message: any) => {
      const dueAt = agents.get(id).limitResumeAt;
      const result = queue.enqueueMessage(id, message);
      if (result.ok && !result.deduped) {
        sent = { ...sent, [dueAt]: (sent[dueAt] ?? 0) + 1 };
        if (dropped.includes(dueAt)) late = true;
      }
      return result;
    },
    isQueueIdleState: queue.isQueueIdleState,
    persistQueueState: queue.persistQueueState,
  } as never);
  if (killed) return;
  const saved = queue.readPersistedQueueRecord("r");
  agents.set("r", {
    info: {
      id: "r",
      name: "r",
      state,
      roomId: "room",
      userId: "m",
      agentType: "claude",
      access: "standard",
      turnMemberIds: [],
      capabilities: { limitResume: true },
    },
    messageQueue: saved?.queue ?? [],
    queueDedupe: saved?.dedupe ?? new Map<string, number>(),
    contextGen: 0,
    lastActiveAt: 0,
    failedTurnRecovery: { kind: "none" },
    autoHandoffPhase: null,
    pendingPermission: null,
    pendingInteraction: null,
    flush: newFlushState(),
    engineTurnAwaitedUntil: 0,
    limitResumeAt: null,
    sessionManager: { sessionId: "session", pendingTurn: null },
  });
  for (const row of JSON.parse(disk.files[AGENTS] ?? "[]"))
    wake.restoreLimitResume(row);
};

mintAgentToken("r", "m", { access: "standard" } as never);
boot_();
const managed = () => agents.get("r");

const withFault = (fault: "none" | "agents" | "queue", step: () => void) => {
  if (!up || (fault !== "none" && failures === FAILED_SAVES)) return;
  if (fault !== "none") failures = failures + 1;
  failAgents = fault === "agents";
  disk.failWrite = fault === "queue";
  step();
  failAgents = false;
  disk.failWrite = false;
};
const change = (step: () => void) => {
  if (!up || killed || changes === CHANGES) return;
  changes = changes + 1;
  step();
};

// A usage limit stops the agent's turn, and the engine names the reset.
export const limitStops = (ahead: 1 | 2, fault: "none" | "agents") =>
  withFault(fault, () => {
    if (
      killed ||
      arms === ARMS ||
      state === "stopped" ||
      !enabled ||
      now + ahead > LAST
    )
      return;
    arms = arms + 1;
    wake.armLimitResume("r", managed(), (now + ahead) * STEP);
    const dueAt = managed().limitResumeAt;
    dropped = dropped.filter((other) => other !== dueAt);
  });

const note = (step: () => void) => {
  const dueAt = managed().limitResumeAt;
  step();
  if (dueAt !== null && !dropped.includes(dueAt))
    dropped = [...dropped, dueAt].sort();
};
// The agent works again.
export const works = (fault: "none" | "agents") =>
  withFault(fault, () => {
    if (killed || managed().limitResumeAt === null) return;
    change(() => note(() => wake.dropLimitResume("r", managed())));
  });
export const switchOff = (fault: "none" | "agents") =>
  withFault(fault, () => {
    if (killed || !enabled) return;
    change(() =>
      note(() => {
        enabled = false;
        wake.dropAllLimitResumes();
      }),
    );
  });
export const kill = () =>
  change(() =>
    note(() => {
      killed = true;
      const gone = managed();
      wake.dropLimitResume("r", gone);
      agents.delete("r");
      queue.removeQueueRecord("r");
      persistAll();
    }),
  );
export const setState = (next: Receiver) =>
  change(() => {
    if (state === next) changes = changes - 1;
    state = next;
    managed().info.state = next;
  });

export const timer = (which: 0 | 1, fault: "none" | "agents" | "queue") =>
  withFault(fault, () => {
    const due = timers[which];
    if (!due || Math.floor(due.at / STEP) > now) return;
    timers = timers.filter((other) => other !== due);
    due.run();
  });
export const timerAndCrash = (writes: 0 | 1 | 2) => {
  const due = timers[0];
  if (!up || crashes === CRASHES || !due || Math.floor(due.at / STEP) > now)
    return;
  disk.left = writes;
  timers = timers.filter((other) => other !== due);
  due.run();
  disk.left = -1;
  stopServer();
};
const stopServer = () => {
  crashes = crashes + 1;
  up = false;
  agents = new Map();
  timers = [];
};
export const crash = () => {
  if (up && crashes < CRASHES) stopServer();
};
export const boot = () => {
  if (up) return;
  if (state === "thinking") state = "idle";
  up = true;
  boot_();
};
export const advance = () => {
  if (now < LAST) now = now + 1;
};

export const resumeOnce = (): boolean =>
  Object.values(sent).every((count) => count <= 1);
// The known gap dropBackAfterFailedSave: a drop whose save failed comes back with a restart.
export const noResumeAfterDrop = (): boolean => !late || failures > 0;
