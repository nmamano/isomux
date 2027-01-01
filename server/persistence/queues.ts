// What waits for an agent across a restart: scheduled messages, message
// queues and turns in flight.
import { join } from "path";
import { readFileSync, existsSync, statSync, utimesSync } from "fs";
import type { ScheduledMessageEntry } from "../../shared/types.ts";
import type { TurnInFlightRecord } from "../restart-wake.ts";
import {
  atomicWriteFileSync,
  ISOMUX_DIR,
  quarantineCorruptFile,
} from "./base.ts";

const SCHEDULED_MESSAGES_FILE = join(ISOMUX_DIR, "scheduled-messages.json");

// Load the raw scheduled-messages array. Returns unknown[] - per-entry shape
// validation belongs to the scheduled-message manager (so it also applies to
// injected test persistence), not here. A corrupt file is QUARANTINED (renamed
// aside with a timestamp suffix) rather than left in place, so a later save
// can never clobber data a human might still want to inspect; the load then
// starts empty. Never throws.
export function loadScheduledMessagesRaw(): unknown[] {
  try {
    if (!existsSync(SCHEDULED_MESSAGES_FILE)) return [];
    const parsed: unknown = JSON.parse(
      readFileSync(SCHEDULED_MESSAGES_FILE, "utf-8"),
    );
    if (!Array.isArray(parsed)) throw new Error("not an array");
    return parsed;
  } catch (err) {
    quarantineCorruptFile(SCHEDULED_MESSAGES_FILE, err);
    return [];
  }
}

// Unlike the other save* helpers, this THROWS on failure: a schedule/cancel
// request whose durable write failed must fail the HTTP request (a memory-only
// scheduled message would silently die on restart - review-pinned behavior).
export function saveScheduledMessages(entries: ScheduledMessageEntry[]) {
  atomicWriteFileSync(
    SCHEDULED_MESSAGES_FILE,
    JSON.stringify(entries, null, 2),
  );
}

const MESSAGE_QUEUES_FILE = join(ISOMUX_DIR, "message-queues.json");

// On-disk shape: { [agentId]: { queue: QueuedMessage[], dedupe: { [cid]: expiresAtMs } } }.
// Per-record shape validation belongs to agent-manager (which also drops
// records for agents no longer on disk); this layer owns only the file
// contract. A corrupt file is QUARANTINED (renamed aside with a timestamp
// suffix) rather than left in place - same policy as scheduled-messages.
// Never throws.
export function loadMessageQueuesRaw(): Record<string, unknown> {
  try {
    if (!existsSync(MESSAGE_QUEUES_FILE)) return {};
    const parsed: unknown = JSON.parse(
      readFileSync(MESSAGE_QUEUES_FILE, "utf-8"),
    );
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch (err) {
    quarantineCorruptFile(MESSAGE_QUEUES_FILE, err);
    return {};
  }
}

// Side-effect-free read of the same file, for callers that must NOT quarantine.
// loadMessageQueuesRaw renames a corrupt file aside; that is right for the boot
// path and wrong for anything read-only (the storage pruner reads the durable
// queue to learn which attachments are still owed to an undelivered message -
// see server/storage-prune.ts - and a dry run must never move a user's file).
//
// EMPTY and UNKNOWN are separate results, deliberately. A caller that is about
// to DELETE files based on "nothing is queued" must not be handed the same
// answer for "the queue is genuinely empty" and "the queue file could not be
// read or parsed". An absent file is a real, valid empty (a fresh box); an
// unreadable or malformed one is `ok: false` and the caller has to decide -
// the pruner treats it as fail-closed.
export type MessageQueuesPeek =
  { ok: true; records: Record<string, unknown> } | { ok: false };

export function peekMessageQueuesRaw(): MessageQueuesPeek {
  if (!existsSync(MESSAGE_QUEUES_FILE)) return { ok: true, records: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(MESSAGE_QUEUES_FILE, "utf-8"));
  } catch {
    return { ok: false };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false };
  }
  return { ok: true, records: parsed as Record<string, unknown> };
}

// THROWS on failure. The ACCEPTANCE path (enqueueMessage) needs the throw to
// roll back and fail the request - an acked-but-unpersisted message would be
// silent loss on restart (review-pinned, mirrors saveScheduledMessages).
// Post-accept callers (drain/cancel/clear) catch and log instead: the backend
// already accepted, and stale disk merely widens at-least-once replay.
export function saveMessageQueues(store: Record<string, unknown>) {
  atomicWriteFileSync(MESSAGE_QUEUES_FILE, JSON.stringify(store, null, 2));
}

const TURNS_IN_FLIGHT_FILE = join(ISOMUX_DIR, "turns-in-flight.json");

// On-disk shape: { [agentId]: TurnInFlightRecord } (server/restart-wake.ts).
// Record validation belongs to restart-wake's boot plan. A corrupt file is
// quarantined, like message-queues.json. Never throws.
// complete: whether the file names every turn that the last run's end cut. Not
// when it is damaged or absent, or when a write of it failed.
export function loadTurnsInFlight(file = TURNS_IN_FLIGHT_FILE): {
  records: Record<string, unknown>;
  complete: boolean;
} {
  try {
    if (!existsSync(file)) return { records: {}, complete: false };
    const parsed: unknown = JSON.parse(readFileSync(file, "utf-8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      throw new Error("not an object");
    return {
      records: parsed as Record<string, unknown>,
      complete: statSync(file).mtimeMs !== 0,
    };
  } catch (err) {
    quarantineCorruptFile(file, err);
    return { records: {}, complete: false };
  }
}

// THROWS on failure; agent-manager catches and logs (best-effort). The file
// then misses a turn, so its time goes to 0, which a full disk still lets it
// do, and the load reads it as not complete. The next good save replaces the
// file and its time.
export function saveTurnsInFlight(
  store: Record<string, TurnInFlightRecord>,
  file = TURNS_IN_FLIGHT_FILE,
): void {
  try {
    atomicWriteFileSync(file, JSON.stringify(store, null, 2));
  } catch (err) {
    try {
      utimesSync(file, 0, 0);
    } catch {
      // No file, which is not complete either, or a disk that takes nothing.
    }
    throw err;
  }
}
