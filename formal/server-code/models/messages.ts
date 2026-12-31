// Scheduled messages: the real manager of server/scheduled-messages.ts on the real message queue of server/message-queue.ts, its pack rule
// and its dedupe keys, with a stop between any two writes and with failed saves.
// The TLA+ original is formal/schedules/Messages.tla (the resume after a usage limit is in resume.ts).
import {
  createScheduledMessageManager,
  DELIVERY_DEADLINE_MS,
} from "../../../server/scheduled-messages.ts";
import { deliveries } from "../stand-ins/message-log.ts";
import { createMessageQueue } from "../../../server/message-queue.ts";
import { MEMBER_PACK_PRESETS } from "../../../shared/pack-fit.ts";
import {
  mintAgentToken,
  revokeAgentToken,
} from "../../../server/identity/tokens.ts";
import { disk } from "../stand-ins/fs.ts";
import type { ScheduledMessageEntry } from "../../../shared/types.ts";

// The configuration.
const LAST: number = 4; // the last clock value; one step is the delivery deadline
const RECEIVER_CHANGES: number = 1;
const FIT_CHANGES: number = 0;
const CRASHES: number = 1;
const FAILED_SAVES: number = 0;
const QUOTA: number = 2;
const PACKED: boolean = false; // the sender's member has a permission pack

type Name = "e1" | "e2";
type Receiver = "live" | "stopped" | "full" | "gone";
const LIST = "/scheduled.json";

let now = 1;
let up = true;
let receiver: Receiver = "live";
let receiverChanges = 0;
let fitChanges = 0;
let crashes = 0;
let failures = 0;
let senderLive = true;
let receiverAccess = "chat"; // the sender's pack takes a receiver at "chat", not one at "office"
// What happened, per message.
let made: Name[] = [];
let ids = { e1: "", e2: "" };
let dueAt = { e1: 0, e2: 0 };
let sent = { e1: 0, e2: 0 };
let cancelled: Name[] = [];
let dropped: Name[] = [];
let faults = { late: false, unfit: false, leapt: false, quota: false };
// The last message the queue refused for now.
let refused: Name | "none" = "none";
const isDead = () => disk.left === 0;

const member = {
  id: "m",
  pack: MEMBER_PACK_PRESETS.workWithAgents,
  rooms: ["in"],
};
const createReceiver = () =>
  ({
    info: {
      id: "r",
      name: "r",
      state: "idle",
      roomId: "in",
      userId: "o",
      agentType: "claude",
      access: receiverAccess,
    },
    messageQueue: [],
    queueDedupe: new Map<string, number>(),
    contextGen: 0,
    lastActiveAt: 0,
    failedTurnRecovery: { kind: "none" },
    autoHandoffPhase: null,
    pendingResume: false,
    pendingModelPick: false,
    pendingEffortPick: false,
    unsavedDelivery: null,
    engineTurnAwaitedUntil: 0,
    flush: {},
  }) as any;
let agents = new Map<string, any>();
let queue: ReturnType<typeof createMessageQueue>;
const bootQueue = () => {
  agents = new Map();
  queue = createMessageQueue({
    agents,
    deliveries,
    getBackend: () => ({}),
    emit: () => {},
    addLogEntry: () => {},
    buildUserMeta: () => undefined,
    getCurrentSessionId: () => null,
    timeZoneOf: () => "UTC",
    maybeFillTopic: () => {},
    resumeIdOrDrop: () => null,
    enqueueCapRefusal: () =>
      receiver === "full"
        ? { ok: false, error: "usage_cap", status: 429 }
        : null,
    // The agent takes what waits: its text leaves the queue, and the key stays.
    requestFlush: (id: string) => {
      const managed = agents.get(id);
      managed.messageQueue = [];
      queue.persistQueueState(id, managed);
    },
    sendNow: () => ({}),
    releaseBackendHold: () => {},
    claimAutoResume: () => {},
    memberPackOf: (id: string | null) =>
      PACKED && id === "m" ? member : undefined,
    killedSenderIdentity: (id: string) =>
      id === "s" && !senderLive
        ? { userId: "m", privileged: false, access: "standard" }
        : null,
    managerRoomsOf: () => undefined,
    recordHeardFrom: () => {},
    senderMemberReachesRoom: () => true,
    settleClock: () => ({ setTimeout: () => 0, clearTimeout: () => {} }),
  } as never);
  if (receiver === "gone") return;
  const managed = createReceiver();
  const saved = queue.readPersistedQueueRecord("r");
  if (saved) {
    managed.messageQueue = saved.queue;
    managed.queueDedupe = saved.dedupe;
  }
  managed.info.state = receiver === "stopped" ? "stopped" : "idle";
  agents.set("r", managed);
};

const readList = (): ScheduledMessageEntry[] =>
  JSON.parse(disk.files[LIST] ?? "[]");
const fits = () => !PACKED || receiverAccess === "chat";
const enqueue = (id: string, message: any) => {
  const { dedupeKey, ...rest } = message;
  const result = queue.enqueueMessage(id, {
    ...rest,
    clientMessageId: dedupeKey,
  });
  disk.failWrite = false; // one save of the queue fails, not each one of the tick
  const name = message.text as Name;
  // A refusal of a dead server counts for nothing; an ok means that the queue has it on disk.
  if (!result.ok && isDead()) return result;
  if (result.ok && !result.deduped) {
    sent = { ...sent, [name]: sent[name] + 1 };
    const waits = made.some(
      (other) =>
        other !== name &&
        sent[other] === 0 &&
        !cancelled.includes(other) &&
        !dropped.includes(other) &&
        dueAt[other] < dueAt[name],
    );
    faults = {
      ...faults,
      late: faults.late || cancelled.includes(name),
      unfit: faults.unfit || !fits(),
      leapt: faults.leapt || waits,
    };
  }
  if (!result.ok && (result.status === 403 || result.status === 404))
    dropped = [...dropped, name];
  if (!result.ok && result.status !== 403 && result.status !== 404)
    refused = name;
  return result;
};

const createManager = () =>
  createScheduledMessageManager({
    enqueue: enqueue as never,
    getAgentDisplay: (id) =>
      (id === "r" ? receiver !== "gone" : senderLive)
        ? { name: id, roomName: "room" }
        : null,
    notifySender: () => {},
    recordSent: () => {},
    delivered: (id, key) => queue.queueKeyDelivered(id, key),
    persistence: {
      load: readList,
      save: (entries) => {
        // A message may leave the list without a delivery when its receiver refused it for a day.
        const gone = readList().filter(
          (old) =>
            refused === old.text &&
            now * DELIVERY_DEADLINE_MS - old.deliverAt > DELIVERY_DEADLINE_MS &&
            !entries.some((e) => e.id === old.id),
        );
        disk.files = { ...disk.files };
        writeList(entries);
        for (const old of gone)
          if (!dropped.includes(old.text as Name))
            dropped = [...dropped, old.text as Name];
      },
    },
    clock: { now: () => now * DELIVERY_DEADLINE_MS },
    scheduler: { setTimeout, clearTimeout, setInterval, clearInterval },
  });
// The list's own save fails when `failNext` says so.
let failNext: "none" | "list" | "queue" = "none";
const writeList = (entries: ScheduledMessageEntry[]) => {
  if (failNext === "list") throw new Error("EIO");
  if (disk.left === 0) throw new Error("dead");
  if (disk.left > 0) disk.left = disk.left - 1;
  disk.files = { ...disk.files, [LIST]: JSON.stringify(entries) };
};

mintAgentToken("s", "m", { access: "standard" } as never);
bootQueue();
let manager = createManager();
const pending = () =>
  made.filter(
    (name) =>
      sent[name] === 0 && !cancelled.includes(name) && !dropped.includes(name),
  ).length;

// A save that fails during the step.
const withFault = (fault: "none" | "list" | "queue", step: () => void) => {
  if (!up || (fault !== "none" && failures === FAILED_SAVES)) return;
  if (fault !== "none") failures = failures + 1;
  failNext = fault;
  disk.failWrite = fault === "queue";
  step();
  disk.failWrite = false;
  failNext = "none";
};

export const schedule = (name: Name, ahead: 1 | 2, fault: "none" | "list") =>
  withFault(fault, () => {
    if (
      !senderLive ||
      made.includes(name) ||
      (name === "e2" && made.length === 0)
    )
      return;
    const waiting = pending();
    const result = manager.schedule({
      senderAgentId: "s",
      receiverAgentId: "r",
      text: name,
      deliverAt: (now + ahead) * DELIVERY_DEADLINE_MS,
    });
    if (!result.ok) return;
    if (waiting >= QUOTA) faults = { ...faults, quota: true };
    made = [...made, name];
    ids = { ...ids, [name]: result.entry.id };
    dueAt = { ...dueAt, [name]: now + ahead };
  });

export const cancel = (name: Name, fault: "none" | "list") =>
  withFault(fault, () => {
    if (made.includes(name) && manager.cancel("s", ids[name]).ok)
      cancelled = [...cancelled, name];
  });

export const tick = (fault: "none" | "list" | "queue") =>
  withFault(fault, () => {
    manager.tick();
    refused = "none";
  });

// The server dies after `writes` more writes of the queue or the list, at any point of a tick.
export const tickAndCrash = (writes: 0 | 1 | 2 | 3) => {
  if (!up || crashes === CRASHES) return;
  disk.left = writes;
  manager.tick();
  refused = "none";
  disk.left = -1;
  crashes = crashes + 1;
  up = false;
};

export const boot = () => {
  if (up) return;
  bootQueue();
  manager = createManager();
  up = true;
};

export const advance = () => {
  if (now < LAST) now = now + 1;
};

export const changeReceiver = (next: Receiver) => {
  if (
    !up ||
    receiverChanges === RECEIVER_CHANGES ||
    receiver === "gone" ||
    receiver === next
  )
    return;
  receiver = next;
  receiverChanges = receiverChanges + 1;
  if (next === "gone") {
    // A kill drops the agent's queue record.
    agents.delete("r");
    queue.removeQueueRecord("r");
  } else agents.get("r").info.state = next === "stopped" ? "stopped" : "idle";
};

// The receiver gets more access than the sender's pack takes, or loses it again.
export const changeAccess = () => {
  if (!up || fitChanges === FIT_CHANGES || receiver === "gone") return;
  fitChanges = fitChanges + 1;
  receiverAccess = receiverAccess === "chat" ? "office" : "chat";
  agents.get("r").info.access = receiverAccess;
};
export const killSender = () => {
  if (!up || fitChanges === FIT_CHANGES || !senderLive) return;
  fitChanges = fitChanges + 1;
  senderLive = false;
  revokeAgentToken("s");
};

export const atMostOnce = (): boolean => sent.e1 <= 1 && sent.e2 <= 1;
export const noDeliveryAfterCancel = (): boolean => !faults.late;
export const cancelHonest = (): boolean =>
  receiver === "gone" || cancelled.every((name) => sent[name] === 0);
export const noLoss = (): boolean =>
  made.every(
    (name) =>
      sent[name] > 0 ||
      cancelled.includes(name) ||
      dropped.includes(name) ||
      readList().some((entry) => entry.text === name),
  );
export const fitAtFire = (): boolean => !faults.unfit;
export const noLeapfrog = (): boolean => !faults.leapt;
export const quotaHolds = (): boolean => !faults.quota;
