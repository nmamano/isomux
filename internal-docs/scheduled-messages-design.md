# Scheduled messages - design proposal (task 8ff369b5)

Goal: let agents send messages to themselves or other agents at a given future time.
Reviewed by Reviewer1; his crash-consistency, timezone, and stopped-recipient points are folded in below.

## Existing path (what we build on)

- `POST /api/agents/:id/messages` (opId `agents.sendMessage`, route table + `routes/handlers/conversation.ts`). Agent-scope callers hit `sendAsAgent` (index.ts), which builds a server-derived structured sender (spoof-proof) and calls `agentManager.enqueueMessage(receiverId, ...)`.
- `enqueueMessage` pushes onto the in-memory `managed.messageQueue` (`QueuedMessage[]`); idle recipient → immediate flush (starts a turn), busy → rides the next turn. The queue is **in-memory only, empty after restart** (documented in `shared/types.ts`).
- Self-send is currently rejected (400 `self_send`). Stopped/error recipients are rejected (409).
- Scheduling precedent: `cronjob-manager.ts` - persisted `nextFireAt` + 60s `tick()` (initial tick ~5s post-boot), injected clock/scheduler seams for deterministic tests.

## API shape

**Recommended: optional `deliverAt` field on the existing POST** (one field, one send surface, legacy contract untouched when absent), plus a small management resource.

- `POST /api/agents/:receiverId/messages` body `{text, deliverAt?, clientMessageId?}`.
  - `deliverAt` absent → behavior unchanged, bit-for-bit.
  - `deliverAt` present, agent scope → validate, store scheduled entry, ack `{scheduledId, deliverAt}` with the normalized UTC value - no fake empty `messageId`.
  - `deliverAt` present, user scope → 400 (explicit reject; never silently send immediately). User scheduling is out of scope for v1; storage leaves room (sender kind).
  - Format: RFC3339 **with required `Z` or explicit offset** (strict pattern check, not bare `Date.parse` - offset-less local forms are ambiguous). Must be in the future (also catches seconds-vs-ms bugs). Stored internally as epoch ms.
  - Idempotency: `clientMessageId` is stored in the entry, so dedupe survives restarts. Duplicate key + same payload → return the ORIGINAL `scheduledId`; same key + different payload → 409 conflict.
- `GET /api/agents/:id/scheduled-messages` - pending entries **scheduled by** `:id` (its outbox).
- `DELETE /api/agents/:id/scheduled-messages/:scheduledId` - cancel; sender-only. 404 if already fired or unknown (cancel-vs-fire race resolves cleanly: ticks are single-threaded, so an entry is either removed before firing or already gone).
- Note the deliberate asymmetry: `:id` is the **recipient** on POST (matches today's send) but the **sender** on GET/DELETE (you manage your own outbox). Documented in the route table comments and system prompt.
- Auth: agent itself (token id == `:id`) or a user with manage rights, same guard family as other per-agent routes.

Alternative considered: separate `POST /api/agents/:id/scheduled-messages` creation endpoint. Cleaner REST, but a second send surface agents must learn; rejected.

## Storage

`~/.isomux/scheduled-messages.json` - flat JSON array, `atomicWriteFileSync` on every mutation (create / cancel / fire), loaded at boot. Entry:

```jsonc
{
  "id": "sm_a1b2c3d4",            // returned as scheduledId
  "senderAgentId": "...",
  "senderName": "...",            // snapshot, used if the sender is deleted before fire
  "senderRoomName": "...",
  "receiverAgentId": "...",
  "text": "...",
  "clientMessageId": "...",       // optional
  "deliverAt": 1784000000000,     // epoch ms
  "createdAt": 1783990000000
}
```

Robustness rules (per review):
- **Persistence failures fail the request**: if the file write throws on create/cancel, return 500 - never hold a memory-only schedule that silently dies on restart.
- **Corrupt file on boot**: quarantine (rename to `scheduled-messages.json.corrupt-<ts>`), log, start empty. Never overwrite unreadable data with `[]`. Per-entry validation on load; invalid entries dropped with a log line.

## Firing

Small new module (`server/scheduled-messages.ts`) mirroring cronjob-manager: injected clock + scheduler seams, `tick()` every 30s + initial tick ~5s post-boot. Tick-based, not one timer per entry (restart-safe for free, no timer bookkeeping; 30s precision is fine). Reentrancy guard on `tick()`.

- Boot catch-up: past-due entries (including those due during downtime) fire on the first tick.
- Fire calls `enqueueMessage` directly with a server-built structured sender - live agent display if the sender still exists (fresher name), else the stored snapshot. (It cannot reuse the `sendAsAgent` dep verbatim: that path rejects unknown senders, which would break delivery for deleted senders.)
- **Sender deletion (decision 2, resolved)**: pending schedules are NOT cancelled when the sender is deleted - they always fire, delivered under the stored snapshot, clearly marked as scheduled with the schedule-time sender identified. The receiver decides what the sender's absence means.
- `enqueueMessage` gains an optional `scheduledFor` passthrough onto `QueuedMessage` (it must copy the field explicitly or it's silently dropped).
- Ordering: due entries fire in `deliverAt` order (createdAt tiebreak). Per recipient, if an entry fails with `queue_full`, later entries for that recipient are NOT attempted that tick - no leapfrogging.
- Failure handling:
  - Recipient deleted → drop entry + best-effort notice to sender.
  - The sender's member is paused by company sign-in (`company-sign-in-design.md`) → the entry waits, does not block later entries of others, and is dropped with a notice once it is more than 24 h late. The member is the sender's manager now, or `senderUserId` of the entry when the sender is gone.
  - Recipient `stopped`/`error` or `queue_full` → entry stays pending; retried each tick (a refused enqueue is a cheap no-op call - no turn starts, no logging per attempt). `stopped` is a deliberate human action, so this can persist: give up **24h after `deliverAt`** → drop + best-effort notice to sender. (State-change-triggered immediate retry is a possible later optimization; the 30s tick bounds staleness well enough for v1.)
  - Pending-but-past-due entries still count against the sender quota until delivered/expired; cancel frees quota.

## Delivery semantics (explicit, per review)

**Exactly once from acceptance to queue handoff (task bffcd461); durable queue semantics after that.**
- Fire order is enqueue-then-persist-removal. The enqueue carries the dedupe key `scheduled:<entry id>` (`server/queue-dedupe-keys.ts`), which the recipient's queue writes to `message-queues.json` in the same write as the item and keeps for 24 h (the delivery deadline). A crash between the enqueue and the removal, or a failed save of the removal and a restart, loads the entry again; the next tick hands it over again, the queue answers `deduped`, and the tick removes the entry with no second line in the sender's log. A failed removal save is also saved again at each tick.
- After the restart, until the tick removes it, such an entry is gone for its sender: the outbox does not list it and a cancel answers 404, as for a fired entry. Both read the queue file's keys (the server answers HTTP before the agents are restored), and neither writes.
- Keys are per sender: a caller's `clientMessageId` becomes `agent:<sender id>:<key>` (or `cron:<job id>:<key>` for a schedule run), so no caller can name a timer's key or block another sender's send. The number of timer keys a recipient keeps is the number of scheduled messages that reached it in the last 24 h; `MAX_PENDING_PER_SENDER` caps pending entries, not that number.
- Not covered: a restart more than 24 h after the hand-off (the key is gone, the entry goes out again), and a kill of the recipient, which removes its queue record with the keys.
- After successful handoff, the message lives in the recipient's queue, which is durable (`~/.isomux/message-queues.json`, replayed on boot; task 9870b472). The queue's own replay after a crash is at-least-once; see `internal-docs/queue-reliability-design.md`.

The two other timers follow the same rule (task bffcd461):
- **Schedule slots** (`server/cronjob-manager.ts`): a scheduled row (a run or a skip) carries `slotAt`, the slot it fired. The row is written first; a write that fails throws, starts nothing, and leaves the slot for the next tick (Run now answers 500 `persist_failed`; a webhook delivery fails). Then the job moves past the slot and is saved; a failed save is retried at each tick. At boot, an overdue slot that has its row takes the fields the tick gave it after that row instead of firing again; a `runs.json` that cannot be parsed counts as holding the row (a corrupt file can lose a slot, never run it twice). A target-agent run that a restart cut after its send shows failed although the target got the message.
- **The resume after a usage limit** (`server/handoff-and-wake.ts`): the check first (a skip clears the resume; a member's open picker, a conversation change or file move under way, a turn of the engine's own and a running flush keep it, and it is tried again every 5 s), then the enqueue under `limit-resume:<agent id>:<due time>` (kept 24 h), then the clear. A crash or a failed save of the clear fires the resume again after the restart, and the queue drops it. A queue write that fails (500) keeps the resume and tries again a minute later. A failed save of a clear is saved again every 5 s until a save works. Not covered: a drop (the agent works again) whose save fails until a restart brings the resume back, and it goes out once (the formal model's gap `dropBackAfterFailedSave`).

## Decisions (RESOLVED by Nil, 2026-07-11)

1. **Crash-consistency at fire time**: at-least-once (enqueue-then-persist-removal; a rare duplicate on crash beats silent loss). **Superseded by Nil, 2026-12-07 (task bffcd461): exactly once**, now that the recipient's queue and its dedupe keys are on disk; the same rule covers schedule slots and the resume after a usage limit (Delivery semantics above).
2. **Deleted senders**: scheduled messages are **always delivered**, even if the sender is dead at fire time, using the stored sender snapshot. Rationale (Nil): the receiver can see the sender is gone and act accordingly - let the receiver decide. So: no cancellation on sender deletion; the delivered message clearly identifies the schedule-time sender and the fact that it was scheduled. One limit (task 9bfc25df): the pack fit still applies at the fire. A killed sender is held to its access when it was killed and its member's pack now, with no reply right (a kill drops it); a sender with neither a live token nor a record is refused. An unfit message is dropped (403), as for a live sender.

## Self-messages

400 `self_send` stays for immediate sends (loop hazard) but is **lifted when `deliverAt` is present** - a future self-message is the reminder/wake-up use case. `scheduledFor` on `QueuedMessage` lets the flush prompt mark it ("scheduled message from yourself, scheduled for <time>") so the recipient doesn't parrot a reply to itself.

### Self-handoff fast path (task 8883e45d, superseding the old deliverAt handoff)

The `/handoff` skill (an agent nearing its context limit continuing on a fresh session) used to piggyback on this path: schedule the brief to itself `deliverAt` ~5s out, then reset. That has two costs - up to a 30s scheduler-tick wait, and a two-call dance (a *raw* self-send can't be used because `newConversation` wipes the in-memory queue, so the brief had to be scheduled, not enqueued). **`POST /api/agents/:id/handoff` replaces it**: one call that resets the session (reuses `newConversation`) then enqueues the brief into the now-fresh session with a `handoff` marker on `QueuedMessage`. Because the enqueue happens *after* the reset, the queue-clear can't drop it, and there's no scheduler-tick delay.

Correctness properties (the endpoint's job is a one-call guarantee, so these are load-bearing):

- **The successful caller's brief is delivered, or that caller is told why not.** The enqueue is the same transactional path as a normal send: on a durable-write failure it rolls back and returns `persist_failed` (500); `agent_stopped`/`queue_full` surface too. The handler *awaits* the reset+enqueue and maps any failure to a real HTTP error - never a false `{ok:true}`.
- **One handoff at a time per agent** (a `handoffInProgress` set in `server/handoff-and-wake.ts`). A second handoff for an agent whose handoff is still running is **rejected with 409 `handoff_in_progress`**, not chained. This is deliberate: chaining a second handoff would let its reset clear the first's just-enqueued brief, so the first caller would get a `200` for a brief that then vanished - a false success. First caller wins and keeps the honest guarantee above; the loser is told to retry. The check-and-set is synchronous (atomic on the single-threaded loop), so exactly one of N concurrent callers proceeds.
- **Ordering caveat (not atomicity).** For the one caller that proceeds, the brief is the fresh session's *first* turn unless an *unrelated* inbound message races in during the sub-second reset drain - the same swap-wake window every `closeAndDrainSession` caller has (full swap/wake serialization is the separate task 154e2c14). In that case the brief simply queues behind the racing message; it is still delivered, never lost. We deliberately do **not** try to out-serialize the platform's known window here.

The `handoff` marker drives its own flush prefix ("[Handoff from your previous session]"), distinct from the scheduled self-prefix, so the fresh copy treats it as its own brief. Auth is the same `conversationReset` split as `new-conversation`. The scheduled-message self path above stays as-is for genuine future reminders/wake-ups.

## Limits

- Max 20 pending per sender → 429 `schedule_full`.
- Max horizon 30 days → 400 `invalid_deliver_at`.

## Test plan

Deterministic via the injected clock/scheduler (cronjob-manager pattern): boot catch-up; persistence-failure → 500; crash-window simulation around fire (the entry goes to the queue again after reload, under the same key, and the deduped answer removes it); clock jumps (backward jump delays, never crashes); recipient deletion / stopped-then-restarted / 24h deadline expiry; same-tick ordering + queue_full no-leapfrog; cancel-vs-fire; clientMessageId idempotency across reload incl. same-key-different-payload 409; corrupt-file quarantine; timer cleanup on dispose.

## Out of scope for v1

UI (GET endpoint leaves room for a pending panel later; post-fire the normal queue chip already shows it); user (member) senders; recurring schedules (cronjobs cover recurring).

## Doc surfaces to update at implementation time

- `server/system-prompt.ts` messaging how-to (deliverAt + list/cancel + self-message note).
- Whatever `internal-docs/documentation.md` lists as affected (route table docs, API reference).
