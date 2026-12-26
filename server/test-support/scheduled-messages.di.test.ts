// Scheduled-messages unit tests (task 8ff369b5). Proves the manager is an
// instantiable unit: enqueue/display/notify/persistence/clock/scheduler are all
// injected, so schedule firing is fully deterministic - no timers, no server,
// no disk (except the quarantine section, which targets the REAL persistence
// helpers against the preload's temp STATE_ROOT on purpose).
//
// Pins the design-resolved delivery semantics (Nil, 2026-07-11; exactly
// once since 2026-12-07, task bffcd461):
//   - enqueue-then-persist-removal; a persist failure after a successful
//     enqueue hands the entry over again after a "restart", under the same
//     dedupe key, so the receiver's queue drops the copy (deduped answer).
//   - Deleted senders still deliver, under the stored snapshot, flagged
//     scheduledSenderGone.
// Plus the review-pinned edges: strict RFC3339 zone requirement, persist
// failures fail the mutation (with in-memory rollback), per-receiver ordering
// with no queue-full leapfrogging, the 24h retry deadline, quota, and
// restart-surviving clientMessageId idempotency.

import { describe, it, expect } from "bun:test";
import { join } from "path";
import { mkdirSync, writeFileSync, readdirSync, readFileSync } from "fs";
import {
  createScheduledMessageManager,
  parseDeliverAt,
  MAX_PENDING_PER_SENDER,
  MAX_HORIZON_MS,
  DELIVERY_DEADLINE_MS,
  type ScheduledMessageManagerDeps,
  type ScheduledDelivery,
} from "../scheduled-messages.ts";
import {
  loadScheduledMessagesRaw,
  saveScheduledMessages,
} from "../persistence.ts";
import { STATE_ROOT } from "../config.ts";
import type { ScheduledMessageEntry } from "../../shared/types.ts";
import type { EnqueueResult } from "../internal-types.ts";

const FIXED_NOW = 1_000_000_000; // fake epoch; proves no real clock is read
const HOUR = 60 * 60 * 1000;

// Recording fake scheduler (as in cronjob-manager-fixture.ts): never auto-fires;
// tests drive captured callbacks by hand.
function fakeScheduler() {
  const timeouts: { fn: () => void; ms?: number }[] = [];
  const intervals: { fn: () => void; ms?: number }[] = [];
  const cleared = { timeouts: 0, intervals: 0 };
  const scheduler: ScheduledMessageManagerDeps["scheduler"] = {
    setTimeout: ((fn: () => void, ms?: number) => {
      timeouts.push({ fn, ms });
      return timeouts.length as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout,
    clearTimeout: () => {
      cleared.timeouts++;
    },
    setInterval: ((fn: () => void, ms?: number) => {
      intervals.push({ fn, ms });
      return intervals.length as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval,
    clearInterval: () => {
      cleared.intervals++;
    },
  };
  return { scheduler, timeouts, intervals, cleared };
}

// A full fake world: mutable agent directory, scripted enqueue outcomes,
// recorded notices, an in-memory persistence with a fail switch.
function makeWorld(over: Partial<ScheduledMessageManagerDeps> = {}) {
  const agents = new Map<string, { name: string; roomName: string }>([
    ["agent-a", { name: "Alice", roomName: "Room 1" }],
    ["agent-b", { name: "Bob", roomName: "Room 2" }],
  ]);
  const enqueueCalls: { receiverId: string; msg: ScheduledDelivery }[] = [];
  let enqueueResult: (receiverId: string) => EnqueueResult = () => ({
    ok: true,
    queued: false,
    messageId: "q1",
  });
  const notices: { senderAgentId: string; text: string }[] = [];
  // Each recordSent call, with whether the entry was still persisted then.
  const recorded: {
    entry: ScheduledMessageEntry;
    messageId: string | undefined;
    stillPersisted: boolean;
  }[] = [];
  let recordThrows = false;
  const store = {
    saved: [] as ScheduledMessageEntry[],
    saveCount: 0,
    failNextSave: false,
  };
  let now = FIXED_NOW;
  const sched = fakeScheduler();
  const deps: ScheduledMessageManagerDeps = {
    enqueue: (receiverId, msg) => {
      enqueueCalls.push({ receiverId, msg });
      return enqueueResult(receiverId);
    },
    getAgentDisplay: (id) => agents.get(id) ?? null,
    notifySender: (senderAgentId, text) => {
      notices.push({ senderAgentId, text });
    },
    delivered: () => false,
    recordSent: (entry, messageId) => {
      recorded.push({
        entry: { ...entry },
        messageId,
        stillPersisted: store.saved.some((e) => e.id === entry.id),
      });
      if (recordThrows) throw new Error("log write failed");
    },
    persistence: {
      load: () => [...store.saved],
      save: (entries) => {
        if (store.failNextSave) {
          store.failNextSave = false;
          throw new Error("disk full");
        }
        store.saved = entries.map((e) => ({ ...e }));
        store.saveCount++;
      },
    },
    clock: { now: () => now },
    scheduler: sched.scheduler,
    ...over,
  };
  return {
    deps,
    agents,
    enqueueCalls,
    setEnqueueResult: (fn: (receiverId: string) => EnqueueResult) => {
      enqueueResult = fn;
    },
    notices,
    recorded,
    setRecordThrows: (v: boolean) => {
      recordThrows = v;
    },
    store,
    setNow: (t: number) => {
      now = t;
    },
    sched,
  };
}

const IN_1H = FIXED_NOW + HOUR;

function scheduleOk(
  m: ReturnType<typeof createScheduledMessageManager>,
  input: Partial<Parameters<typeof m.schedule>[0]> = {},
) {
  const r = m.schedule({
    senderAgentId: "agent-a",
    receiverAgentId: "agent-b",
    text: "hello future",
    deliverAt: IN_1H,
    ...input,
  });
  if (!r.ok) throw new Error(`schedule failed: ${r.code}`);
  return r.entry;
}

// Drive the manager's tick via the captured interval callback (start() first).
function makeTicker(
  m: ReturnType<typeof createScheduledMessageManager>,
  sched: ReturnType<typeof fakeScheduler>,
) {
  m.start();
  const tick = sched.intervals[0]?.fn;
  if (!tick) throw new Error("start() registered no interval");
  return tick;
}

describe("parseDeliverAt", () => {
  it("accepts RFC3339 with Z or numeric offset (and normalizes to epoch ms)", () => {
    expect(parseDeliverAt("2026-07-12T09:30:00Z")).toBe(
      Date.parse("2026-07-12T09:30:00Z"),
    );
    expect(parseDeliverAt("2026-07-12T09:30:00.250Z")).toBe(
      Date.parse("2026-07-12T09:30:00.250Z"),
    );
    // Same instant expressed with an offset parses to the same epoch.
    expect(parseDeliverAt("2026-07-12T11:30:00+02:00")).toBe(
      Date.parse("2026-07-12T09:30:00Z"),
    );
    // Seconds are optional per RFC3339 profile here.
    expect(parseDeliverAt("2026-07-12T09:30Z")).toBe(
      Date.parse("2026-07-12T09:30:00Z"),
    );
  });

  it("rejects offset-less local forms (ambiguous zone)", () => {
    expect(parseDeliverAt("2026-07-12T09:30:00")).toBeNull();
    expect(parseDeliverAt("2026-07-12 09:30:00Z")).toBeNull();
    expect(parseDeliverAt("2026-07-12")).toBeNull();
  });

  it("rejects bare epoch numbers and garbage (seconds-vs-ms guard)", () => {
    expect(parseDeliverAt("1784000000")).toBeNull();
    expect(parseDeliverAt("1784000000000")).toBeNull();
    expect(parseDeliverAt("tomorrow")).toBeNull();
    expect(parseDeliverAt("")).toBeNull();
  });

  it("rejects shape-valid but impossible dates", () => {
    expect(parseDeliverAt("2026-13-40T09:30:00Z")).toBeNull();
  });
});

describe("schedule (create)", () => {
  it("stores a persisted entry with sender snapshot and returns it", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const entry = scheduleOk(m, { clientMessageId: "k1" });
    expect(entry.id).toMatch(/^sm_[0-9a-f]{8}$/);
    expect(entry.senderName).toBe("Alice");
    expect(entry.senderRoomName).toBe("Room 1");
    expect(entry.deliverAt).toBe(IN_1H);
    expect(entry.createdAt).toBe(FIXED_NOW);
    expect(w.store.saved).toHaveLength(1);
    expect(w.store.saved[0].id).toBe(entry.id);
    expect(w.store.saved[0].clientMessageId).toBe("k1");
  });

  it("rejects past / now / beyond-horizon deliverAt with invalid_deliver_at", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    for (const deliverAt of [
      FIXED_NOW - 1,
      FIXED_NOW,
      FIXED_NOW + MAX_HORIZON_MS + 1,
    ]) {
      const r = m.schedule({
        senderAgentId: "agent-a",
        receiverAgentId: "agent-b",
        text: "x",
        deliverAt,
      });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.status).toBe(400);
        expect(r.code).toBe("invalid_deliver_at");
      }
    }
    expect(w.store.saveCount).toBe(0);
  });

  it("rejects an unknown receiver (404) and empty text (400)", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const r1 = m.schedule({
      senderAgentId: "agent-a",
      receiverAgentId: "agent-nope",
      text: "x",
      deliverAt: IN_1H,
    });
    expect(
      !r1.ok && r1.status === 404 && r1.code === "recipient_not_found",
    ).toBe(true);
    const r2 = m.schedule({
      senderAgentId: "agent-a",
      receiverAgentId: "agent-b",
      text: "",
      deliverAt: IN_1H,
    });
    expect(!r2.ok && r2.status === 400 && r2.code === "invalid_text").toBe(
      true,
    );
  });

  it("enforces the per-sender pending quota with 429 schedule_full", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    for (let i = 0; i < MAX_PENDING_PER_SENDER; i++) {
      scheduleOk(m, { text: `msg ${i}` });
    }
    const r = m.schedule({
      senderAgentId: "agent-a",
      receiverAgentId: "agent-b",
      text: "one too many",
      deliverAt: IN_1H,
    });
    expect(!r.ok && r.status === 429 && r.code === "schedule_full").toBe(true);
    // Another sender is unaffected (quota is per sender).
    const r2 = m.schedule({
      senderAgentId: "agent-b",
      receiverAgentId: "agent-a",
      text: "fine",
      deliverAt: IN_1H,
    });
    expect(r2.ok).toBe(true);
  });

  it("clientMessageId: same payload dedupes to the ORIGINAL entry; different payload conflicts 409", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const entry = scheduleOk(m, { clientMessageId: "retry-key" });
    const dup = m.schedule({
      senderAgentId: "agent-a",
      receiverAgentId: "agent-b",
      text: "hello future",
      deliverAt: IN_1H,
      clientMessageId: "retry-key",
    });
    expect(dup.ok && dup.deduped && dup.entry.id === entry.id).toBe(true);
    expect(w.store.saved).toHaveLength(1);
    const conflict = m.schedule({
      senderAgentId: "agent-a",
      receiverAgentId: "agent-b",
      text: "DIFFERENT text",
      deliverAt: IN_1H,
      clientMessageId: "retry-key",
    });
    expect(
      !conflict.ok &&
        conflict.status === 409 &&
        conflict.code === "client_message_id_conflict",
    ).toBe(true);
    // The key is per sender: agent-b may reuse it freely.
    const other = m.schedule({
      senderAgentId: "agent-b",
      receiverAgentId: "agent-a",
      text: "unrelated",
      deliverAt: IN_1H,
      clientMessageId: "retry-key",
    });
    expect(other.ok).toBe(true);
  });

  it("a persist failure fails the create (500) and rolls back in-memory state", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    w.store.failNextSave = true;
    const r = m.schedule({
      senderAgentId: "agent-a",
      receiverAgentId: "agent-b",
      text: "doomed",
      deliverAt: IN_1H,
    });
    expect(!r.ok && r.status === 500 && r.code === "persist_failed").toBe(true);
    expect(m.listBySender("agent-a")).toHaveLength(0);
    expect(w.store.saved).toHaveLength(0);
  });
});

describe("list / cancel", () => {
  it("listBySender returns only the sender's entries, soonest first", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const late = scheduleOk(m, { deliverAt: IN_1H + HOUR, text: "late" });
    const early = scheduleOk(m, { deliverAt: IN_1H, text: "early" });
    scheduleOk(m, { senderAgentId: "agent-b", receiverAgentId: "agent-a" });
    const listed = m.listBySender("agent-a");
    expect(listed.map((e) => e.id)).toEqual([early.id, late.id]);
  });

  it("cancel removes + persists; wrong sender and unknown id collapse to 404", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const entry = scheduleOk(m);
    // Another sender cannot cancel it (and cannot distinguish it from absent).
    const foreign = m.cancel("agent-b", entry.id);
    expect(!foreign.ok && foreign.status === 404).toBe(true);
    const unknown = m.cancel("agent-a", "sm_ffffffff");
    expect(!unknown.ok && unknown.status === 404).toBe(true);
    expect(m.cancel("agent-a", entry.id).ok).toBe(true);
    expect(m.listBySender("agent-a")).toHaveLength(0);
    expect(w.store.saved).toHaveLength(0);
    // Cancel of an already-cancelled id is 404 (already fired looks the same).
    const again = m.cancel("agent-a", entry.id);
    expect(!again.ok && again.status === 404).toBe(true);
  });

  it("a persist failure fails the cancel (500) and restores the entry", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const entry = scheduleOk(m);
    w.store.failNextSave = true;
    const r = m.cancel("agent-a", entry.id);
    expect(!r.ok && r.status === 500 && r.code === "persist_failed").toBe(true);
    expect(m.listBySender("agent-a").map((e) => e.id)).toEqual([entry.id]);
  });

  // Task bffcd461: an entry the receiver's durable queue already holds (a
  // crash or a failed save after its hand-off loaded it again) is gone for
  // its sender: not listed, and its cancel answers 404 like a fired one. Both
  // only read; the tick removes it (deduped answer).
  it("an entry whose key is in the receiver's durable queue is not listed and does not cancel; neither writes", () => {
    const deliveredKeys = new Set<string>();
    const w = makeWorld({
      delivered: (receiverId, key) => deliveredKeys.has(`${receiverId}|${key}`),
    });
    const m = createScheduledMessageManager(w.deps);
    const gone = scheduleOk(m, { text: "went out" });
    const pending = scheduleOk(m, { text: "still pending" });
    deliveredKeys.add(`agent-b|scheduled:${gone.id}`);
    const saves = w.store.saveCount;

    expect(m.listBySender("agent-a").map((e) => e.id)).toEqual([pending.id]);
    const cancel = m.cancel("agent-a", gone.id);
    expect(cancel).toMatchObject({
      ok: false,
      status: 404,
      code: "scheduled_message_not_found",
    });
    expect(w.store.saveCount).toBe(saves);
    expect(w.store.saved.map((e) => e.id).sort()).toEqual(
      [gone.id, pending.id].sort(),
    );
    // The control: the entry that did not go out cancels.
    expect(m.cancel("agent-a", pending.id)).toEqual({ ok: true });
  });

  it("cancel frees quota", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const entries = Array.from({ length: MAX_PENDING_PER_SENDER }, (_, i) =>
      scheduleOk(m, { text: `msg ${i}` }),
    );
    expect(m.cancel("agent-a", entries[0].id).ok).toBe(true);
    expect(
      m.schedule({
        senderAgentId: "agent-a",
        receiverAgentId: "agent-b",
        text: "fits again",
        deliverAt: IN_1H,
      }).ok,
    ).toBe(true);
  });
});

describe("firing (tick)", () => {
  it("fires due entries with scheduledFor + live sender display, removes + persists them; not-due entries wait", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const due = scheduleOk(m, { deliverAt: IN_1H, text: "due" });
    scheduleOk(m, { deliverAt: IN_1H + HOUR, text: "not yet" });
    const tick = makeTicker(m, w.sched);
    tick();
    expect(w.enqueueCalls).toHaveLength(0); // nothing due yet
    // Live rename between schedule and fire: fire uses the FRESH display.
    w.agents.set("agent-a", { name: "Alice2", roomName: "Room 1b" });
    w.setNow(IN_1H + 1);
    tick();
    expect(w.enqueueCalls).toHaveLength(1);
    const call = w.enqueueCalls[0];
    expect(call.receiverId).toBe("agent-b");
    expect(call.msg.text).toBe("due");
    expect(call.msg.scheduledFor).toBe(IN_1H);
    expect(call.msg.scheduledSenderGone).toBeUndefined();
    expect(call.msg.sender).toEqual({
      kind: "agent",
      agentId: "agent-a",
      agentName: "Alice2",
      roomName: "Room 1b",
    });
    expect(m.listBySender("agent-a").map((e) => e.text)).toEqual(["not yet"]);
    expect(w.store.saved.map((e) => e.text)).toEqual(["not yet"]);
    expect(w.store.saved.find((e) => e.id === due.id)).toBeUndefined();
  });

  it("boot catch-up: past-due entries loaded from persistence fire on the initial tick", () => {
    const w = makeWorld();
    const m1 = createScheduledMessageManager(w.deps);
    scheduleOk(m1, { deliverAt: IN_1H });
    // "Restart": a fresh manager over the same store, clock past deliverAt
    // (the downtime covered the delivery window).
    w.setNow(IN_1H + HOUR);
    const w2sched = fakeScheduler();
    const m2 = createScheduledMessageManager({
      ...w.deps,
      scheduler: w2sched.scheduler,
    });
    m2.start();
    expect(w2sched.timeouts).toHaveLength(1); // initial catch-up tick
    w2sched.timeouts[0].fn();
    expect(w.enqueueCalls).toHaveLength(1);
    expect(m2.listBySender("agent-a")).toHaveLength(0);
  });

  // The enqueue still checks a deleted sender's pack fit (task 9bfc25df,
  // member-pack.test.ts); a refusal drops the entry as below.
  it("DELETED SENDER is enqueued under the stored snapshot, flagged scheduledSenderGone (Nil's decision)", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    scheduleOk(m);
    w.agents.delete("agent-a");
    w.setNow(IN_1H + 1);
    const tick = makeTicker(m, w.sched);
    tick();
    expect(w.enqueueCalls).toHaveLength(1);
    const msg = w.enqueueCalls[0].msg;
    expect(msg.sender.agentName).toBe("Alice"); // schedule-time snapshot
    expect(msg.sender.roomName).toBe("Room 1");
    expect(msg.scheduledSenderGone).toBe(true);
    expect(m.listBySender("agent-a")).toHaveLength(0);
  });

  it("deleted RECEIVER drops the entry and notifies the sender", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const entry = scheduleOk(m);
    w.setEnqueueResult(() => ({
      ok: false,
      error: "agent not found",
      status: 404,
    }));
    w.setNow(IN_1H + 1);
    const tick = makeTicker(m, w.sched);
    tick();
    expect(m.listBySender("agent-a")).toHaveLength(0);
    expect(w.notices).toHaveLength(1);
    expect(w.notices[0].senderAgentId).toBe("agent-a");
    expect(w.notices[0].text).toContain(entry.id);
  });

  it("a receiver that no longer fits the sender's pack drops the entry and notifies the sender, with no retry", () => {
    // Task 134b8f77: the receiver moved up between the schedule and the fire,
    // so the enqueue refuses it by the pack rule. A retry would only refuse
    // again until the 24h deadline.
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const entry = scheduleOk(m);
    w.setEnqueueResult(() => ({
      ok: false,
      error: "agent_does_not_fit",
      status: 403,
    }));
    w.setNow(IN_1H + 1);
    const tick = makeTicker(m, w.sched);
    tick();
    tick();
    expect(w.enqueueCalls).toHaveLength(1);
    expect(m.listBySender("agent-a")).toHaveLength(0);
    expect(w.notices).toHaveLength(1);
    expect(w.notices[0].senderAgentId).toBe("agent-a");
    expect(w.notices[0].text).toContain(entry.id);
  });

  it("retryable failures (stopped receiver) stay pending and deliver on a later tick", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    scheduleOk(m);
    w.setEnqueueResult(() => ({
      ok: false,
      error: "agent_stopped",
      status: 409,
    }));
    w.setNow(IN_1H + 1);
    const tick = makeTicker(m, w.sched);
    tick();
    tick();
    expect(w.enqueueCalls).toHaveLength(2); // retried, cheap no-ops
    expect(m.listBySender("agent-a")).toHaveLength(1);
    expect(w.notices).toHaveLength(0);
    // Receiver comes back: next tick delivers.
    w.setEnqueueResult(() => ({ ok: true, queued: true, messageId: "q9" }));
    tick();
    expect(m.listBySender("agent-a")).toHaveLength(0);
  });

  it("gives up 24h past deliverAt: drops + notifies the sender", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const entry = scheduleOk(m);
    w.setEnqueueResult(() => ({
      ok: false,
      error: "agent_stopped",
      status: 409,
    }));
    const tick = makeTicker(m, w.sched);
    w.setNow(IN_1H + DELIVERY_DEADLINE_MS); // exactly at the deadline: still retrying
    tick();
    expect(m.listBySender("agent-a")).toHaveLength(1);
    w.setNow(IN_1H + DELIVERY_DEADLINE_MS + 1);
    tick();
    expect(m.listBySender("agent-a")).toHaveLength(0);
    expect(w.notices).toHaveLength(1);
    expect(w.notices[0].text).toContain(entry.id);
  });

  it("fires same-receiver due entries in deliverAt order and never leapfrogs a queue-full one", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    scheduleOk(m, { deliverAt: IN_1H + 1, text: "second" });
    scheduleOk(m, { deliverAt: IN_1H, text: "first" });
    scheduleOk(m, {
      senderAgentId: "agent-b",
      receiverAgentId: "agent-a",
      deliverAt: IN_1H,
      text: "other receiver",
    });
    w.setNow(IN_1H + HOUR);
    // agent-b's queue is full; agent-a accepts.
    w.setEnqueueResult((receiverId) =>
      receiverId === "agent-b"
        ? { ok: false, error: "queue_full", status: 429 }
        : { ok: true, queued: true, messageId: "q1" },
    );
    const tick = makeTicker(m, w.sched);
    tick();
    // "first" was attempted and failed; "second" was NOT attempted (no
    // leapfrog); the other receiver's entry was attempted independently.
    expect(
      w.enqueueCalls.map((c) => ({ r: c.receiverId, t: c.msg.text })),
    ).toEqual([
      { r: "agent-b", t: "first" },
      { r: "agent-a", t: "other receiver" },
    ]);
    expect(m.listBySender("agent-a")).toHaveLength(2);
    // Queue clears: next tick delivers both, in order.
    w.setEnqueueResult(() => ({ ok: true, queued: true, messageId: "q2" }));
    tick();
    expect(w.enqueueCalls.slice(1).map((c) => c.msg.text)).toEqual([
      "other receiver",
      "first",
      "second",
    ]);
  });

  // Task bffcd461: a failed save of the removal is saved again at the next
  // tick, also when nothing is due then, so a later restart does not load
  // the entry. In memory the removal held: no second hand-off meanwhile.
  it("a failed save of the removal is saved again at the next tick", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    scheduleOk(m);
    w.setNow(IN_1H + 1);
    const tick = makeTicker(m, w.sched);
    w.store.failNextSave = true;
    tick();
    // The enabling condition: the hand-off happened and the save failed.
    expect(w.enqueueCalls).toHaveLength(1);
    expect(w.store.saved).toHaveLength(1);
    tick();
    expect(w.enqueueCalls).toHaveLength(1);
    expect(w.store.saved).toHaveLength(0);
  });

  // Task bffcd461: after a restart from a file that still holds a handed-over
  // entry, the tick hands it over again with the SAME key, so the receiver's
  // queue answers deduped; the entry is then removed, with no second line in
  // the sender's log and no notice.
  it("after a restart, the entry goes to the queue again under the same key, and a deduped answer removes it with no second record", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const entry = scheduleOk(m);
    w.setNow(IN_1H + 1);
    w.store.failNextSave = true;
    makeTicker(m, w.sched)();
    expect(w.recorded).toHaveLength(1);
    // The file the restart loads still holds the entry.
    expect(w.store.saved.map((e) => e.id)).toEqual([entry.id]);

    w.setEnqueueResult(() => ({ ok: true, queued: false, deduped: true }));
    const sched2 = fakeScheduler();
    const m2 = createScheduledMessageManager({
      ...w.deps,
      scheduler: sched2.scheduler,
    });
    makeTicker(m2, sched2)();
    expect(w.enqueueCalls.map((c) => c.msg.dedupeKey)).toEqual([
      `scheduled:${entry.id}`,
      `scheduled:${entry.id}`,
    ]);
    expect(w.store.saved).toHaveLength(0);
    expect(m2.listBySender("agent-a")).toHaveLength(0);
    expect(w.recorded).toHaveLength(1);
    expect(w.notices).toHaveLength(0);
  });

  it("a backward clock jump delays firing without dropping anything", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    scheduleOk(m);
    w.setNow(FIXED_NOW - HOUR); // clock jumped back below createdAt
    const tick = makeTicker(m, w.sched);
    tick();
    expect(w.enqueueCalls).toHaveLength(0);
    expect(m.listBySender("agent-a")).toHaveLength(1);
    w.setNow(IN_1H + 1);
    tick();
    expect(w.enqueueCalls).toHaveLength(1);
  });
});

// The sender-side record of a fired message (task 40b82508): the sender's log
// search finds what it sent. The record is best-effort and must never change
// delivery. It is written before the removal (task bffcd461): a crash after
// the removal then never loses it, because a deduped hand-off after the
// restart records nothing.
describe("firing: the record in the sender's log", () => {
  it("records a delivered message once, with its queue id, before the removal is persisted", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    const entry = scheduleOk(m, { text: "check the build" });
    w.setEnqueueResult(() => ({ ok: true, queued: true, messageId: "q7" }));
    w.setNow(IN_1H + 1);
    const tick = makeTicker(m, w.sched);
    tick();
    tick();
    expect(w.recorded).toHaveLength(1);
    expect(w.recorded[0]).toEqual({
      entry,
      messageId: "q7",
      stillPersisted: true,
    });
    expect(w.store.saved).toHaveLength(0);
  });

  it("records nothing while delivery is retried or after the entry is dropped", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    scheduleOk(m);
    w.setEnqueueResult(() => ({
      ok: false,
      error: "agent_stopped",
      status: 409,
    }));
    w.setNow(IN_1H + 1);
    const tick = makeTicker(m, w.sched);
    tick();
    w.setEnqueueResult(() => ({
      ok: false,
      error: "agent not found",
      status: 404,
    }));
    tick();
    // Both outcomes were reached: one retry, then a drop with a notice.
    expect(w.enqueueCalls).toHaveLength(2);
    expect(w.notices).toHaveLength(1);
    expect(w.recorded).toHaveLength(0);
  });

  it("records nothing for a message to self or from a deleted sender", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    scheduleOk(m, { receiverAgentId: "agent-a", text: "note to self" });
    scheduleOk(m, {
      senderAgentId: "agent-b",
      receiverAgentId: "agent-a",
      text: "from a gone sender",
    });
    w.agents.delete("agent-b");
    w.setNow(IN_1H + 1);
    makeTicker(m, w.sched)();
    // Both messages were delivered.
    expect(w.enqueueCalls.map((c) => c.msg.text).sort()).toEqual([
      "from a gone sender",
      "note to self",
    ]);
    expect(w.recorded).toHaveLength(0);
  });

  it("a failing record neither re-fires the message nor stops the tick", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    scheduleOk(m, { text: "first", deliverAt: IN_1H });
    scheduleOk(m, { text: "second", deliverAt: IN_1H + 1 });
    w.setRecordThrows(true);
    w.setNow(IN_1H + 2);
    const tick = makeTicker(m, w.sched);
    tick();
    tick();
    expect(w.recorded.map((r) => r.entry.text)).toEqual(["first", "second"]);
    expect(w.enqueueCalls.map((c) => c.msg.text)).toEqual(["first", "second"]);
    expect(m.listBySender("agent-a")).toHaveLength(0);
    expect(w.store.saved).toHaveLength(0);
  });
});

describe("load validation / lifecycle", () => {
  it("drops invalid records on load, keeps valid ones", () => {
    const w = makeWorld();
    const valid: ScheduledMessageEntry = {
      id: "sm_00000001",
      senderAgentId: "agent-a",
      senderName: "Alice",
      senderRoomName: "Room 1",
      receiverAgentId: "agent-b",
      text: "kept",
      deliverAt: IN_1H,
      createdAt: FIXED_NOW,
    };
    const m = createScheduledMessageManager({
      ...w.deps,
      persistence: {
        load: () => [
          valid,
          null,
          42,
          { id: "sm_bad" }, // missing fields
          { ...valid, id: "sm_00000002", deliverAt: "soon" }, // wrong type
        ],
        save: (entries) => w.deps.persistence.save(entries),
      },
    });
    expect(m.listBySender("agent-a").map((e) => e.id)).toEqual(["sm_00000001"]);
  });

  it("start registers the initial timeout + interval once; stop clears both", () => {
    const w = makeWorld();
    const m = createScheduledMessageManager(w.deps);
    m.start();
    m.start(); // idempotent
    expect(w.sched.timeouts).toHaveLength(1);
    expect(w.sched.intervals).toHaveLength(1);
    m.stop();
    expect(w.sched.cleared).toEqual({ timeouts: 1, intervals: 1 });
    m.stop(); // idempotent
    expect(w.sched.cleared).toEqual({ timeouts: 1, intervals: 1 });
  });
});

describe("production persistence (temp STATE_ROOT)", () => {
  const file = join(STATE_ROOT, "scheduled-messages.json");

  it("round-trips entries through scheduled-messages.json", () => {
    mkdirSync(STATE_ROOT, { recursive: true });
    const entry: ScheduledMessageEntry = {
      id: "sm_roundtrip",
      senderAgentId: "agent-a",
      senderName: "Alice",
      senderRoomName: "Room 1",
      receiverAgentId: "agent-b",
      text: "persist me",
      deliverAt: IN_1H,
      createdAt: FIXED_NOW,
    };
    saveScheduledMessages([entry]);
    expect(loadScheduledMessagesRaw()).toEqual([entry]);
    saveScheduledMessages([]);
    expect(loadScheduledMessagesRaw()).toEqual([]);
  });

  it("quarantines a corrupt file (renamed aside, never overwritten with [])", () => {
    mkdirSync(STATE_ROOT, { recursive: true });
    writeFileSync(file, "{not json![");
    expect(loadScheduledMessagesRaw()).toEqual([]);
    const quarantined = readdirSync(STATE_ROOT).filter((f) =>
      f.startsWith("scheduled-messages.json.corrupt-"),
    );
    expect(quarantined.length).toBeGreaterThanOrEqual(1);
    expect(readFileSync(join(STATE_ROOT, quarantined[0]), "utf-8")).toContain(
      "not json!",
    );
    // A non-array JSON payload is corrupt too.
    writeFileSync(file, '{"entries":[]}');
    expect(loadScheduledMessagesRaw()).toEqual([]);
  });
});

// Company sign-in paused the sender's member (task ab6183d8).
describe("firing: a paused member", () => {
  // Alice's agent belongs to "u-alice", Bob's to "u-bob".
  function office(opts: { entries?: ScheduledMessageEntry[] } = {}) {
    const managers = new Map([
      ["agent-a", "u-alice"],
      ["agent-b", "u-bob"],
      ["agent-c", "u-carol"],
    ]);
    const paused = new Set<string>();
    const w = makeWorld({
      managerOf: (id) => managers.get(id) ?? null,
      memberPaused: (userId) => paused.has(userId),
    });
    w.agents.set("agent-c", { name: "Carol", roomName: "Room 1" });
    w.store.saved = opts.entries ?? [];
    const m = createScheduledMessageManager(w.deps);
    const remove = (id: string) => {
      managers.delete(id);
      w.agents.delete(id);
    };
    const sent = () => w.enqueueCalls.map((c) => c.msg.text);
    return { w, m, managers, paused, remove, sent };
  }

  it("waits in the pause, holds up no other sender, and goes once after it", () => {
    const o = office();
    scheduleOk(o.m, { text: "hers" });
    scheduleOk(o.m, {
      senderAgentId: "agent-c",
      text: "another",
      deliverAt: IN_1H + 1,
    });
    const tick = makeTicker(o.m, o.w.sched);
    o.paused.add("u-alice");
    // The receiver's pause stops nobody.
    o.paused.add("u-bob");
    o.w.setNow(IN_1H + 2);
    tick();
    expect(o.sent()).toEqual(["another"]);
    o.w.setNow(IN_1H + DELIVERY_DEADLINE_MS);
    tick();
    expect([o.sent().length, o.w.notices, o.w.store.saved.length]).toEqual([
      1,
      [],
      1,
    ]);
    o.paused.delete("u-alice");
    tick();
    tick();
    expect(o.sent()).toEqual(["another", "hers"]);
  });

  it("is dropped with one notice once it is over 24 hours late in the pause, and not after it", () => {
    const o = office();
    const entry = scheduleOk(o.m);
    const tick = makeTicker(o.m, o.w.sched);
    o.paused.add("u-alice");
    o.w.setNow(IN_1H + DELIVERY_DEADLINE_MS + 1);
    tick();
    expect([o.sent(), o.w.store.saved]).toEqual([[], []]);
    expect(o.w.notices.map((n) => n.senderAgentId)).toEqual(["agent-a"]);
    expect(o.w.notices[0].text).toContain(entry.id);
    o.paused.delete("u-alice");
    tick();
    expect([o.sent(), o.w.notices.length]).toEqual([[], 1]);
    // As today: late after a stopped server, and nobody is paused.
    const late = scheduleOk(o.m, {
      deliverAt: IN_1H + DELIVERY_DEADLINE_MS + 2,
    });
    o.w.setNow(late.deliverAt + 2 * DELIVERY_DEADLINE_MS);
    tick();
    expect(o.sent()).toHaveLength(1);
  });

  it("asks the agent's manager of now, and for a deleted agent the one of the schedule", () => {
    const o = office();
    const kept = scheduleOk(o.m, { text: "moved to Carol" });
    scheduleOk(o.m, { senderAgentId: "agent-c", text: "deleted" });
    expect(o.w.store.saved.find((e) => e.id === kept.id)?.senderUserId).toBe(
      "u-alice",
    );
    // A restart keeps who they were.
    const after = office({ entries: structuredClone(o.w.store.saved) });
    after.managers.set("agent-a", "u-dan");
    after.remove("agent-c");
    const tick = makeTicker(after.m, after.w.sched);
    after.w.setNow(IN_1H + 1);
    after.paused.add("u-dan");
    after.paused.add("u-carol");
    tick();
    expect(after.sent()).toEqual([]);
    after.paused.delete("u-dan");
    after.paused.add("u-alice");
    tick();
    expect(after.sent()).toEqual(["moved to Carol"]);
    after.paused.delete("u-carol");
    tick();
    expect(after.sent()).toEqual(["moved to Carol", "deleted"]);
  });

  it("goes out when nobody knows the member: an entry of before, of a deleted agent", () => {
    const first = office();
    scheduleOk(first.m);
    const [entry] = first.w.store.saved;
    delete entry.senderUserId;
    const o = office({ entries: [entry] });
    o.remove("agent-a");
    o.paused.add("u-alice");
    o.w.setNow(IN_1H + 1);
    makeTicker(o.m, o.w.sched)();
    expect(o.sent()).toHaveLength(1);
  });
});
