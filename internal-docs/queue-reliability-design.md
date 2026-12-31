# Message-queue reliability bundle - design (tasks da065287, 9870b472, 314ee9fb)

Worktree: `~/nil/isomux-worktrees/queue-reliability`. Designed together per the
board note; written by Isomuxer6, reviewed by Reviewer6 (v1 review: request
changes on 3 points; this is v2 with his findings folded in - deltas marked
[v2]).

The TLA+ model in `formal/turns/README.md` checks this machinery.

## Background: the delivery machinery today

- `enqueueMessage` pushes onto in-memory `managed.messageQueue`; idle receiver →
  immediate `flushQueue`, busy → rides the next idle transition (`updateState`'s
  flush trigger).
- `flushQueue` is gated by `managed.flushInProgress` (set at entry, cleared in
  its `finally`). Since task e7cd6259 it is `managed.flush.running`, set only
  by `requestFlush` (`server/queue-flush.ts`). Between those points it can await: (a) an in-flight turn's
  `pendingTurn` handoff, (b) `managed.abortPromise`, (c) `runAgentTurn`
  (plugins → `session.send` → `await turn`).
- `pendingTurn` is `{resolve, reject}` (no promise stored). Two places wait on
  an in-flight turn by REPLACING it with a wrapper object that delegates to the
  original and additionally wakes the waiter: flushQueue's handoff wait
  (agent-manager.ts ~3384) and `tryHotAbort` (~4461).
- The per-agent session lifecycle - `installSession`, `closeAndDrainSession`,
  `replaceSession` / `replaceWith`, `drainConsumerBounded`, `createTurnDeferred`,
  `clearLiveTurn`, `turnIsLive` and the consumer loop `consume` - lives in
  `server/session-manager.ts` as one `SessionManager` per agent, reached as
  `managed.sessionManager` (task 798922c1). agent-manager.ts keeps `flushQueue`,
  `abort` / `tryHotAbort`, `createSession` (prompt and env assembly) and the
  per-event work. Line numbers in this document are those of the
  pre-extraction agent-manager.ts.

## Task da065287 - flushInProgress strands true; queued message sits forever

### Root cause (the lost-wakeup class)

The wrap-and-wake pattern has an orphaning hole. `runAgentTurn` (agent-turn.ts
~258) cleans up its deferred on a `session.send` throw ONLY when
`managed.pendingTurn === ownPending`. Once a waiter has wrapped the deferred,
that identity check is false, so runAgentTurn skips the reject - and if no
turn_completed / error event / session swap follows (send failed, so the backend
owes nothing), the wrapper is never settled. The parked flushQueue never wakes,
`flushInProgress` stays true forever, and every delivery path for that agent
(enqueue trigger, state-transition trigger, Send-now → flushQueue) is gated off
 - exactly the production evidence (Isomuxer1 2026-06-21: idle agent, queued
message, Send-now dead for that one agent only).

More generally: any code holding a direct reference to the original deferred can
settle it without going through `managed.pendingTurn`, and any code replacing
`managed.pendingTurn` can orphan a waiter. The pattern is unsound; patching one
interleaving leaves the class open.

### Fix, three layers

**Layer 1 - kill the wrap-and-wake pattern (the class, not the instance).**
`SessionManager.pendingTurn` (the `PendingTurn` record; it lived on
`ManagedAgent` when this was written) becomes `{ promise: Promise<void>; resolve; reject }`
(createTurnDeferred stores the promise it already builds). Waiters ATTACH
instead of replacing:

```ts
const pending = managed.pendingTurn; // [v2] snapshot once, never re-read
if (pending) await pending.promise.catch(() => {});
```

at both wait sites (flushQueue handoff; tryHotAbort, still raced with its 7s
timeout). Promise semantics wake every attached waiter on any settle, from any
settle site; nothing is ever replaced, so runAgentTurn's ownership check now
holds whenever it should. Audit of all settle/null sites after this change
(turn_completed resolve; error-event reject; the consumer loop's catch reject
(`SessionManager.consume`); closeAndDrainSession reject; createTurnDeferred stale-supersede reject;
runAgentTurn own-cleanup reject): every site that nulls also settles, so an
attached waiter can only hang if the deferred NEVER settles - which requires a
backend contract violation, covered by layers 2–3.

Backstop in the same layer: the consumer loop's CLEAN stream-end path (loop exits, no
throw, no swap, not aborting) currently returns without settling a still-owned
pendingTurn - a backend whose stream ends silently mid-turn strands `await
turn`. [v2, per review] Handle the still-bound clean end in BOTH cases, not
just mid-turn: if `this.session === boundSession && !this.aborting` →
(a) settle any owned pendingTurn (null + reject "stream ended unexpectedly
mid-turn"), and (b) null `session`/`consumerPromise` and flip dormant=true
(mirroring closeAndDrainSession's flip) so the manager never retains a dead
session pointer - the next message wakes cleanly through flushQueue's
`!session` resume branch instead of sending into a corpse. No-op when adapters
behave (Codex already synthesizes a failed turn_completed on subprocess exit).
The mid-turn case gets a dedicated test. [v2.1, per final review] After the
cleanup, a mid-turn stream end leaves state thinking/tool_executing, which
enqueueMessage treats as busy and flushQueue rejects - so the "next message
wakes it" claim only holds if we also normalize state: after logging the
unexpected end, flip busy state → waiting_for_response (matching the dead-turn
normalization), letting the existing queue trigger work. ALL cleanup/state
mutation in this path is guarded by `deps.isStillManaged(host) &&
this.session === boundSession` so a replacement consumer or a killed agent
is untouched.

**Layer 2 - bound closeAndDrainSession's drain await.**
The other permanent-hang path under flushQueue is `await managed.abortPromise`
where abort() itself is parked in replaceSession → closeAndDrainSession →
`await oldConsumer`, i.e. a session whose `stream()` never returns after
`close()`. Race that await against `CONSUMER_DRAIN_TIMEOUT_MS` (15s, named
constant; timer cleared on the normal path); on timeout, a loud console.error
diagnostic and proceed. Safety: the consumer's `this.session !==
boundSession` guard already discards late events from the zombie stream. [v2]
The on-disk .jsonl overlap risk (dying-old vs starting-new subprocess writing
the same session file - the drain-before-install rationale in the
replaceSession header) REMAINS REAL on the timeout path and stays explicitly
documented at the timeout site; it trades a rare corrupted resume against a
permanent office-visible wedge. BackendSession exposes no harder termination
primitive than `close()` (checked: stream/send/approve/abort/canAbortInPlace/
getContextUsage/close), so there is nothing stronger to escalate to before
proceeding; if adapters grow a hard-kill later, the timeout path should call it
first. Recovery then flows through the completely normal path: abort's finally
runs, abortPromise resolves, the parked flush wakes, the new session installs,
the queue delivers.

**Layer 3 - self-heal watchdog (unknown-bug backstop; the task's "a queued
message cannot sit indefinitely while the agent is idle" guarantee).**
New manager method `sweepStuckFlushes(stuckMs = 60_000)` exported like
`sweepIdleAgents`, driven by a 30s `setInterval` in index.ts's
`import.meta.main` block (tests call the method directly with `stuckMs` of
their choosing; no timer leaks into the harness - same pattern as the idle
sweep). Per agent, act only when ALL hold:

- `messageQueue.length > 0`
- `isQueueIdleState(info.state)` && `!inMultiStepFlow(managed)`

This signature excludes every legitimate wait: a running turn holds state
thinking/tool_executing (we deliberately do NOT watchdog busy states - a long
turn is indistinguishable from a hung one); permission/pick flows are
inMultiStepFlow; normal handoffs/aborts resolve well under the deadline.

Then:
- `!flushInProgress` and the OLDEST item's `queuedAt` older than `stuckMs` → a
  trigger was missed; just `flushQueue()` (idempotent, benign). Generic
  self-heal for missed-trigger bugs, known and unknown.
- `flushInProgress` and `managed.flushStartedAt` older than `stuckMs` ([v2]
  age computed from flushStartedAt for an active flush - an old queued item
  can coexist with a fresh, healthy flush) → forced recovery.

[v2, per review - the v1 epoch-fence force-clear had a correctness hole: an
epoch check at flushQueue's await boundaries cannot fence a zombie already
parked inside runAgentTurn/session.send; force-clearing the flag and starting
a second flush could put BOTH prompts on the backend. Dropped entirely.]

Forced recovery instead reuses the existing cancellation machinery so the
zombie is SETTLED, never raced: console.error + one chat system entry
("Message delivery stalled; recovering."), then a bounded session replacement
exactly like abort's slow path (`pickAutoResumeSessionId` → `replaceSession`
with resume-or-fresh + the stale-auto-resume cleanup). That path:
- bumps `turnCancelToken` (a zombie parked pre-send throws SessionSwappedError
  at its next checkpoint),
- rejects `pendingTurn` (a zombie parked on the handoff attach or `await turn`
  wakes),
- closes the old session (a zombie parked in `session.send` gets settled by
  the adapter's request teardown),
- is itself bounded by Layer 2's drain timeout.
The zombie's own catch/finally then clears `flushInProgress` and re-fires the
flush - recovery flows through the NORMAL flushQueue lifecycle; the flag is
never cleared out from under a live flush, so at most one flush can ever be
sending. (v3 below lets go of a flush that this does not end.)

**[v3, task 20832b49, GitHub #134] The ladder and the way out.** The sweep
lives in `server/queue-watchdog.ts`. v2 replaced the session every 5 minutes
with no end, and a flush whose wait no session could end kept its flag until a
restart. Two rules of the text above changed:

- **What it looks at.** An agent with a queued message or an open delivery
  attempt (`server/delivery-attempt.ts`): a flush, a direct send or a
  handoff's brief turn, until the engine takes the input. The attempt names
  what it waits on, and the log line says it. An attempt before its send is
  stuck after 60 s. A send is stuck after 10 minutes with no new step
  (`BackendSession.sendStep`) and no event, also while the agent shows busy.
- **The steps**, 5 minutes apart: two new sessions; then a new shared server,
  when the engine has one (`Backend.sharedServer`, OpenCode) and no turn on it
  makes progress, and one more session on it; then the end. The agent goes to
  `error` with one chat line, and the messages stay queued. A server that
  started after the attempt counts as replaced: the first of several stuck
  agents replaced it.
- **After the end**, messages of agents and apps only queue. A member's
  message, a new conversation, a resume or a settings change starts a new
  round. A delivery or an empty queue starts the count again.
- **A flush can be let go.** The session closes first and gets the time of
  Layer 2 to end. What is still open then loses `flush.running`, and a direct
  message goes back in the queue. A let-go attempt checks its record after
  each wait and does nothing more, so there is still one live flush at a time.
- **A prompt that is out is not sent twice.** Closing an OpenCode session
  aborts the prompt request, and `send()` then answers that the engine can
  have the input. The attempt ends as taken and is not let go.
- **A wait for the shared server is no stall** while another turn works on
  that server: one chat line names whose turn it is. New turns wait behind
  such a caller (`OpenCodeSupervisor.waitUntilCurrent`), so turns that overlap
  cannot hold it back for ever.

`ManagedAgent`: `attempts`, `stall`, `lastForcedRecoveryAt`.

## Task 9870b472 - durable queues across restarts

**Store.** `~/.isomux/message-queues.json`:

```jsonc
{ "<agentId>": {
    "queue": [ /* QueuedMessage[], verbatim (attachments are hash-file refs - cheap) */ ],
    "dedupe": { "<clientMessageId>": 1784000000000 /* expiresAtMs */ }
} }
```

Written with `atomicWriteFileSync`. Corrupt file at boot → quarantine to
`.corrupt-<ts>` and start empty (exact scheduled-messages pattern,
persistence.ts ~1265).

**Write path. [v2, restructured per review]** UI emission stays pure:
`emitQueueUpdate` does NO disk I/O. Instead:

- **Acceptance is transactional.** enqueueMessage: push the item AND record the
  dedupe entry in memory, then ONE combined `atomicWriteFileSync` of the
  agent's `{queue, dedupe}` record. If the write throws: roll back both
  in-memory mutations and return `{ok:false, status:500, error:
  "persist_failed"}` - a successful ack after a failed persist would be
  silent-loss-on-restart and would hide the retry signal from the sender.
  Only after the persist succeeds: emitQueueUpdate + recordDedupe's TTL
  bookkeeping + the idle flush kick. The single combined write also removes
  the two-write crash window (queue persisted, dedupe not → restart replays
  without the retry key). This 500 surfaces on both the agent POST and the
  human busy-queue path; scheduled-messages' tick treats it as retryable
  (non-404 → stays pending), which is correct.
- **A cancel is transactional too** (`cancelQueued`, task bb1adfc9). When its
  save fails, the item goes back to its place and the cancel answers 500
  `persist_failed`: a restart would deliver a message whose sender read that it
  was cancelled.
- **The other post-accept mutations are best-effort.** Drain (onSendAccepted),
  the four clear paths, surfaceBackendNotConfigured's drain
  (server/agent-auth.ts):
  `persistQueueState(agentId, managed)` alongside their existing
  emitQueueUpdate; on write failure console.error and continue - the backend
  already accepted (or the user explicitly cleared), and stale disk merely
  widens at-least-once replay. `kill()` deletes the agent's key (best-effort).
- A comment on `ManagedAgent.messageQueue` pins the rule: every mutation site
  must call the matching persist helper.

**Boot replay.** `restoreOrReviveAgent` seeds `managed.messageQueue` and
`queueDedupe` from the store (expired dedupe entries dropped; array order = 
delivery order preserved). Keys for agents no longer on disk are pruned in one
pass at load. At the end of `restoreAgents`, fire-and-forget `flushQueue` for
every agent with a replayed non-empty queue - the turn runner is configured
before restoreAgents runs (index.ts ~4268 vs ~4299), and the flush wakes the
dormant agent through the existing `!session` resume branch, so delivery
resumes exactly where the restart cut it off. The watchdog (task 1, layer 3)
is the belt-and-braces if a kick is ever missed.

**Semantics: at-least-once.** The drain persists inside onSendAccepted, i.e.
after the backend accepted the prompt; a crash in the window between
send-accept and the removal write replays an already-delivered message on next
boot. This mirrors Nil's resolved decision for scheduled messages
(enqueue-then-persist-removal; a rare duplicate beats silent loss) - echoed in
the report as a policy note, not decided fresh here. The `clientMessageId`
dedupe map surviving restarts closes the sender-retry-across-restart duplicate
window the board called out.

**Sessions the engine never saved (task 5d8e6cd4).** A message leaves the
queue when the process accepts it. A process killed during its first turn
(a restart seconds after a new session or a handoff) can leave a transcript
with no conversation in it, and the engine answers its resume with "No
conversation found". Two parts close that:

- Claude's `inspectStoredSession` reads a small transcript (64 KB or less):
  every line parses and none has a `uuid` → `"empty"`; anything else →
  `"durable"` (an absent file too: the path is computed, so a miss must not
  drop a real conversation). The auto-resume policy drops an empty session.
- The record keeps what the process accepted:
  `ManagedAgent.unsavedDelivery`, stored as `unsaved: {sessionId, items, open}` in
  the agent's record. runAgentTurn writes it at send-accept (in the drain's
  own store write); the system_init of a fresh session gives a record with no
  id that session's id, on disk just before agents.json gets it; every
  `turn_completed` clears it, except an interrupted one and one that answers
  the engine's own input (`engineInput`), and a Stop takes its own turn's send
  out. Every
  site that installs a session calls `resumeIdOrDrop`: on a drop, the
  dropped session's items go back to the head of the queue, with one chat
  line, in one store write (`requeueUnsavedDelivery`); with no session id, a
  record with no id goes back the same way but with no chat line (the agent
  answers it as usual; only the server log names it). Boot restore does the
  same from the stored record. An errored agent whose session is dropped starts a fresh
  session on the next message, `/handoff` or failed turn's recovery (task
  394d8430) instead of refusing it; a
  continue (limit resume, restart wake, office sign-in continue) sent to it
  is not queued, since its conversation is gone. One that waits in the queue
  goes at a drop, at a boot with no session to resume, at a conversation
  change other than a handoff, and when a direct turn starts ahead of the
  queue (`dropQueuedContinues`, `continuesTurn`).
- The two files can disagree after a restart: a write failed, or the server
  stopped between them (task 3be3bafc). The record's `open` mark says that its
  conversation is still the agent's: the boot restores the session an open
  record names, whatever agents.json holds. A conversation change (a clear, a
  handoff, an engine change, a /resume of another session, an edit) closes
  the record on disk before agents.json changes, and removes one with no id,
  so a message that the member threw away does not come back. A record with no
  id beside a session to resume takes that session's id, and the reconcile
  below asks the engine. A record without the mark (from an older server)
  changes nothing at a boot.
- While no process runs and the record holds messages (`resendWaits`), a
  member's message and a skill run go through the queue, behind the messages
  the wake sends again.

**A resumed session and the record (task de7a5f14).** A resume used to keep
the record until the next turn end cleared it, so a message the engine took
and had not saved was lost; a failed turn's input waited for a new message.
Now:

- `BackendSession.send` resolves with a receipt naming the input in the
  engine's conversation: Claude a new uuid per send on the `SDKUserMessage`
  (the CLI keeps it on the user line, and drops a second message with a uuid
  it has, so a resend gets a new one); Codex the turn id from `turn/start`'s
  answer (Codex writes the input after it answers); OpenCode the prompt's id.
  The record keeps one group per send with its id, stored as
  `unsaved: {sessionId, items, groups}` (`items` stays for older readers; a
  record with no groups reads as one group with no id).
- `settleInputs(ids)` on the installed session answers which ids the
  conversation holds: Claude reads the transcript through the session store
  (member hosts too), Codex lists the thread's turns, newest first, back
  to the oldest one asked about (a turn with a userMessage item), OpenCode reads the messages and withdraws each other id's
  pending inbox row. Null: cannot tell (no transcript, a failed read).
- An OpenCode turn retried on a new server (task 824be3df) sends the input
  again under a new prompt id: the transport emits `input_renamed`, and the
  record's group takes the new id (persisted).
- `reconcileUnsavedDelivery` runs at the start of a flush, after the wake, when
  the record belongs to the agent's conversation and has a group with an id
  and no answer: saved groups go, the rest go back to the head of the queue
  (the chat already shows them), once per agent at a time, checked again after
  the wait, bounded at 30 s. A null answer marks the groups: they are not sent
  again and wake nothing, and the next turn end clears them.
- A record alone wants a flush (`flushStillWanted`), and starts the boot kick.
- The failed-turn recovery counts the record: with nothing queued, it resumes
  the session in a new process (closing the one that took the record) and
  reconciles; when the engine saved everything, the agent stays in error. A
  drop that puts messages back in an errored agent's queue (an access change)
  schedules the recovery.
- A Stop removes only the stopped turn's send; earlier groups stay.

- A turn stopped in place (Send now on Codex or OpenCode) ends with
  `turn_completed` interrupted, and the record stays for the reconcile. A probe
  of Codex 0.179.0 with a stub API showed why: stopped within about 3 ms after
  `turn/started`, a turn can end with no input in the thread, and Codex did not
  write it later.

A result of Claude that answers a notice about background work, and names no
message sent to it, is marked `engineInput`. Claude sends one at the end of a
turn it starts on its own, and an empty one when it resumes a session whose
last process ended in a turn with background work. It never ends a turn the
office started.

Known limits: Codex writes an input to the model's history about a millisecond
before its turn list shows it. A stop or a death between the two reads as "not
saved", and the message goes again (the same probe).

Known limits: a process killed after the send was accepted but before Claude
created the file leaves no file, which reads as durable, so its resume still
fails. Skill runs and message edits pass no resend, so they are not recorded.
A skill run whose conversation is gone goes back in the queue all the same
(runAgentTurn marks the error `beforeSend` when no record holds the message).

## Task 394d8430 - a failed turn's queue waits for a new message

`error` is not a queue-idle state, and only an incoming message started the
recovery of an errored agent. So a message queued during a turn that then
failed, or a steer the engine accepted and released, waited until somebody
sent another message.

Now `updateState` notes a turn that ended in error: the move into `error`
from a live turn (busy, or parked on a prompt with `pendingTurn` still open;
the backend `error` event enters `error` before it rejects the deferred).
`recoverQueueAfterFailedTurn` waits with `afterStopShows` (restart-wake.ts:
`RESTART_WAKE_CLEAR_DELAY_MS` on the restart-wake clock, then two event loop
turns), so a server stop that killed the engine shows first, also when the
deaths blocked the loop past the clock wait. It
starts the recovery an incoming message starts (`resumeIdOrDrop` +
`claimAutoResume`). It does nothing when the agent left `error`, a recovery,
abort or swap runs, the queue is held, nothing waits, the server stops, or a usage
limit stopped the turn (`turnFlags.limitStopped`, set by every
`usage_limit_stop`: the limit resume, when on, delivers at the reset).
With an empty queue, two unsaved records still count: one of the agent's
session that the engine can be asked about (`unsettledUnsaved`, task de7a5f14),
and one whose process ended before it reported a session (`namelessUnsaved`,
task bb1adfc9), which goes back in the queue for a fresh session.

It also does nothing when no session can start in the agent's folder
(`failed-turn-folder.ts`, task f3d3b7c0): the retry cannot work until the folder
is fixed. The folder is checked as the user the agent runs as, and only a
missing, wrong or closed one counts; a check that fails for another reason keeps
the recovery. The messages wait for the next message, the chat gets one line
that names the folder, and the streak's recovery stays free.

Once per failure streak (`failedTurnRecovery`): a send the engine never
took, or a dropped session's requeue, leaves the queue as long as it was, so
"each failure uses one delivery" does not bound it. A completed turn or an
incoming message that claims the recovery clears it. A second failure
in a row leaves the agent in `error` with its queue, as before.

The member reads the failure once (`failed-turn-lines.ts`, task a740c89b). A
failure line of the second try that says what one of the first try said, Details
included, is not written while the chat has nothing new since the second try
began. The first line shows at once. The state is "running" until the flush of
the second try ends, so a later failure shows. When the engine reports a
failed turn before it answers the send, the flush writes the messages first, so
the line stands under them; they are marked `echoed` in the queue until the send
ends.

## Task 314ee9fb - out-of-band swap strands a pre-send-cancelled flush

When an out-of-band `replaceSession` (setPrivileged; /model and /effort picks
on a busy agent) cancels a flush parked pre-send, the flush turn's `beginTurn`
already claimed state=thinking, nobody resets it, and no idle transition ever
fires - the queued item sits, and worse, the agent LOOKS busy forever (all
ingress queues behind a dead turn).

**Fix [v2, ownership-gated per review].** The v1 "no NEW turn can have begun"
invariant is false in one window: during closeAndDrainSession's drain await
`session` is null, so if the agent is (or becomes) idle-state, an inbound
message can wake a session via flushQueue's `!session` branch - or
`wakeSessionForSend` on the human path - and be mid-pre-send (state=thinking,
pendingTurn=null) when replaceSession resumes; v1 would clobber that live wake
session AND mis-normalize its state. Fix, four parts:

1. **Serialize the flush-wake against a swap:** flushQueue's session-recovery
   (`!session`) branch bails when `info.sessionSwapping` is true - the
   post-swap kick (part 4) re-fires it against the properly installed session.
   This makes the common wake path defer to the swap instead of racing it.
2. **Conditional install:** when replaceSession resumes from the drain and
   `this.session !== null`, another installer won the window (e.g.
   wakeSessionForSend). Do NOT clobber it: close the caller's never-installed
   newSession and skip install. Strictly better than today's clobber (which
   leaves the wake turn sending into a foreign session). Residual race noted:
   for /resume-pick / fork-style callers a concurrent wake now wins and the
   pick no-ops - a rarer and safer failure than cross-thread delivery; full
   swap/wake serialization remains task 154e2c14, out of scope here.
3. **Ownership-gated normalization:** ONLY in the we-installed branch (which
   is atomic with the `session === null` check - no await between), apply: if
   `info.state` is thinking/tool_executing AND `pendingTurn === null` →
   `updateState(agentId, "waiting_for_response")`. Within the owned branch the
   old justification holds: the pre-swap turn is provably dead
   (closeAndDrainSession rejected or token-cancelled it) and no new turn can
   exist (any wake would have installed a session, contradicting ownership).
4. **Explicit post-swap flush kick** at the end of replaceSession (after the
   sessionSwapping=false emit): `flushQueue(agentId).catch(...)` - flushQueue
   itself re-checks state/queue/flow/flushInProgress. This is needed
   independently of normalization: when the agent was idle-state throughout
   (so normalization no-ops and updateState's same-state trigger never fires),
   a flush bailed by part 1 would otherwise never retry.

No-op paths: abort's slow path (state already waiting_for_response;
kick no-ops on empty/being-flushed queues), /clear / resume / editMessage
(since df2c820b these hold the queue across the swap and carry it to the
next session; at most the state gets fixed).

Task 082ab039 (2026-11-06) replaced parts 2 and 3's premise: a swap now
holds the session slot from its close until its caller's steps are done, so
no wake installs during the drain (a send waits for the swap, or is queued
when the swap switches the conversation) and part 2's branch is gone. Part 3
also skips a turn a waiting send claimed during the drain.

Contract change: the pinned test "an unexpected session swap in the same window
still surfaces the 'will retry' message" (queue.test.ts ~925) currently asserts
the item STAYS queued with no retry; it will now additionally assert the queue
drains post-swap and the item reaches the post-swap session.

## Test plan

FakeSession additions (test-support only): a knob to make `send()` park until
the test settles it (resolve or reject on command), and `hangOnClose` (close()
marks closed but the stream ends only when the test calls endStream() - models
a wedged subprocess, releasable for the swap-race test).

1. **Lost-wakeup / handoff semantics (da065287 L1):** kickoff turn parked in
   the send window on an `abortInPlace` FakeSession that acks abort() but emits
   no turn_completed; queue a second message; POST /send-now; then reject the
   parked send. Pre-fix the settle bypasses the installed wrapper(s) and
   delivery only limps in via the 7s hot-abort timeout (with an error-state
   detour); post-fix the rejection settles the shared promise, all attached
   waiters wake, and the queued item delivers promptly with
   `flushInProgress === false` after. Assert prompt delivery + final state.
2. **Wedged-drain recovery (L2):** `hangOnClose` session; abort path parks in
   the drain; with a test-set drain timeout, delivery resumes through the
   normal path into the replacement session, exactly once. [v2.1 - epoch
   wording removed; epochs no longer exist.]
3. **Watchdog (L3):** gentle path - a real missed-trigger scenario (message
   queued during a pending model/effort pick that gets cancelled without a
   state transition, if reachable; else the closest real construction) sits
   idle until `sweepStuckFlushes(0)` delivers it. Forced path - honest
   scoping: once L1/L2 exist, every wire-constructible wedge is already
   recovered by L1/L2 themselves, so the forced path is exercised via a
   test-support wedge hook (`_testWedgeFlush`, same convention as
   `_testSeedTerminalBuffer`): assert forced recovery ATTEMPTS (session
   replaced, chat entry logged, `lastForcedRecoveryAt` stamped, cooldown
   respected on an immediate second sweep, `flushInProgress` never externally
   cleared) - NOT delivery, which per the accepted residue depends on the
   zombie settling. Negative tests: sweep never fires for busy agents, fresh
   flushes, inMultiStepFlow, or empty queues.
4. **Durable queues (9870b472):** file written on enqueue / emptied on drain
   (assert on `srv.stateRoot`); `srv.restart()` replays order-preserved and the
   boot kick delivers the coalesced prompt (busy-note + prefixes) with
   user_message provenance; same `clientMessageId` re-POSTed after restart is
   deduped (no double delivery); newConversation/cancel clear the file; kill
   removes the key; corrupt file quarantines and boots empty.
5. **Post-swap retrigger (314ee9fb):** update the pinned setPrivileged test as
   above (drains + reaches post-swap session + "will retry" still logged).
6. **[v2] Mid-turn clean stream end (da065287 L1 backstop):** turn in flight
   (send accepted, awaiting turn_completed), endStream() without one while
   still bound → caller unwedged (pendingTurn rejected), dead session pointer
   released (dormant), error surfaced per existing conventions.
7. **[v2] Wake-during-swap race (314ee9fb gating):** idle-state replaceSession
   (setPrivileged on an idle agent) with the old session's drain blocked via
   hangOnClose; inbound message lands mid-drain; release the drain → the
   message is not lost and delivers into the post-swap session exactly once;
   no live pre-send turn gets mis-normalized or clobbered.

`bun test server/test-support/queue.test.ts` plus the full suite; ESLint on
touched files.

## Doc surfaces (per internal-docs/documentation.md)

- `shared/types.ts` (`AgentInfo.queue` "Empty after server restart",
  QueuedMessage header) and `internal-types.ts` (`messageQueue` "In-memory only
  - not persisted") comments → update to durable semantics.
- `internal-docs/scheduled-messages-design.md` delivery-semantics section +
  `scheduled-messages.ts` header bullet 3 ("a crash before the flush loses it")
  → now durable after handoff; loss window closed.
- `docs/features.md` / `how-it-works.md` / site chatbot prompt: check for any
  "queued messages don't survive restarts" caveat and update if present
  (marketing copy stays capability-level per convention).

## Scope-fence & flags

- No new endpoints or API fields. New `~/.isomux/message-queues.json` is
  mechanism.
- Flag to manager: (a) at-least-once boot replay (rare post-crash duplicate) - 
  echoes the existing scheduled-messages decision; (b) [v2] a queue-persistence
  write failure at ACCEPTANCE now fails the send with 500 `persist_failed`
  (durable contract honored; sender knows to retry); post-accept persistence
  failures degrade to at-least-once with loud logs; (c) post-swap
  normalization makes an agent whose busy turn was killed by /model / /effort /
  setPrivileged visibly return to waiting_for_response (previously stuck
  "thinking") - that's the bug fix, but it is observable; (d) [v2] on the
  15s drain-timeout path the .jsonl overlap risk between the wedged old
  subprocess and its replacement is accepted and documented (permanent wedge
  is worse than a rare corrupted resume).

## Task 694ad993 - a direct send cut before the engine takes it

A direct send (message, command, edited message) waits in `runAgentTurn`
before its send, for the member usage cap or a context sample. When the session
ends or changes in that wait, or while `send()` itself waits,
`SessionManager.cancelSince` says what cancelled it:

- A Stop since the turn began: `SessionSwappedError`. The message stays unsent,
  also when another cancel follows the Stop. Send-now and a move call `abort()`
  too, but are not a Stop.
- Any other cancel: `SwappedBeforeSendError`. The caller queues the message
  again (`requeueSwappedSend`), and the next flush sends it. From then on it is
  a normal queued item.

A stream that ends on its own while `send()` waits also moves the cancel token
(`streamEndToken`), but it is a death, not a cancel. The turn fails, unless a
cancel comes after it and before `send()` throws: that cancel decides as above,
for a queued message too.

The chat shows the message once: `echoed` marks an item the chat already shows,
and every path that empties the chat clears the mark or never sets it.

## Task 48109646 - the cut message keeps its place

A cut send ends only when its own wait ends, for example when the engine's start
fails. `server/untaken-send.ts` keeps one record per send from the moment it
claims the agent until the engine takes it or its caller has put the message
back:

- `flushQueue` waits for the open records before it takes its batch, so the older
  message and the later one go in one turn. The wait is bounded
  (`CONSUMER_DRAIN_TIMEOUT_MS`): after that the queue goes out, and the older
  message follows when its send ends. A Stop closes the record at once: its
  message does not come back.
- The message goes back behind what was in the queue when it was sent, and ahead
  of everything newer except a handoff brief.
- `queueGoesFirst` is the one question for "queue it or send it": a new message,
  command or skill waits while a record is open, a running flush still has a
  queue, or the agent's files move.
- An `abort()` between the claim and the turn cuts the send too. A swap there does
  not: the send goes to the session it installs.
- A cancel ends the wait for the usage reading. A process that dies does not.
- After a stop in place, the cut send waits for the end of its own turn. That end
  can come after the engine's answer, and would end the next turn.

`BackendSession.send` answers `taken: false` when a close or a stop came before the
engine got the input (Claude: while its MCP servers connect; OpenCode: before the
prompt request), or when the process ended by itself (Claude: the CLI reports a
missing conversation and exits while its MCP servers connect, task 41084243). In
the last case, with no cancel, runAgentTurn writes the record though no process is
left: a gone conversation's drop sends the message to the fresh one, and after a
plain death the failed-turn recovery asks the engine. The one-shot notices wait for
the next send. A cancel after the end decides about the message as before.

A Claude process that closes while it starts has taken the input and never saved
it: only a Stop clears that send from the unsaved record, so after a Send now the
reconcile puts it back. A send that the engine takes only after the Stop makes no
record.
