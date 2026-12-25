# Steer delivery: reach a busy agent without a phantom rejection

> Status: SHIPPED in lane steer-interrupt (2026-09-26), as ruled by the PM: §3.1's acceptance is "our callback
> returned the text" (no transcript read), and §5 is settled. Tasks 0a248523 (P0, steer read as a human rejection) and 7529b23b (P3, deliver
> at the next tool boundary). Builds on `message-steering-design.md` §2.1, which shipped the `steer` flag.
> Codex receivers joined in task 85706f13 (2026-10-19): §3.4 delivers their steers with `turn/steer`.
> OpenCode receivers joined on the `@opencode/cli` 2.2.5 pin (2026-11-11): §3.5 delivers their steers through
> the session's own inbox. Every engine now takes agent steers at a boundary.
> A member's words on a voice call take the same way into their own running call turn (task d49f6630,
> `voice-conversation-design.md`), and only into that one.

## 1. The failure, reproduced

Isolated office (temp `ISOMUX_HOME`, port 4731), 2026-09-26. A Claude Opus 5.5 agent ("Receiver") runs
`bash slow.sh 30` (30 steps, 5 s each) as step 1 of a 3-step job. A second agent ("Sender") steers it with
`{"text":"FYI from Sender: I am starting on the docs now. No action needed from you.","steer":true}`. Ack:
`{"queued":false,"steered":true}`.

The steer aborts the turn. Claude has no in-place abort, so isomux closes the CLI and resumes the session. The
Receiver's model then reads, in order:

1. the cut Bash call's `tool_result`, `is_error: true`: *"The user doesn't want to proceed with this tool use.
   The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what
   you are doing and wait for the user to tell you how to proceed."*
2. `[Request interrupted by user for tool use]`
3. isomux's flush: *"[Note: this message was queued while you were processing your previous turn - the sender
   had not seen your most recent reply when they sent it.]"* + the sender prefix + the steer text.

Its reply: *"I'm still stopped. `bash slow.sh 30` never ran because you declined that command, so steps 2 and 3
haven't happened either. Tell me when you want me to continue."* The script had run 14 steps. So the agent
stalls, blames the member, and is wrong about the state on disk.

A steer that lands between tools (no tool in flight) also stalls: the model reads `[Request interrupted by
user]` and replied *"Tester, you interrupted me before step 3 … Should I go ahead?"*

Every piece of the wrong story comes from the abort. Item 3 is also wrong: a steer is not queued.

## 2. What each engine can do instead

Probed with the SDK directly (`@anthropic-ai/claude-agent-sdk` 0.3.280, same CLI binary isomux uses), 2026-09-26:

| Lever | Running tool | Result |
|---|---|---|
| Push a user message into the live `query()` input, no priority | finishes | Folded in at the next tool boundary; one result, `user_message_uuids` lists both sends. But when no tool boundary is left, it runs as a **separate follow-on turn** right after the result, and that result's `queued_turn_count` was 0. |
| Same, `priority:"now"` | finishes | Ends the turn at the boundary and starts a new turn: the follow-on case, always. |
| `PostToolBatch` hook returns `additionalContext` | finishes | Model reads it before its next request and acts on it in the same turn (probe: steer asked for an extra line in `summary.txt`; model wrote it and said "the Reviewer agent asked for it partway through"). Main thread only when we skip inputs with `agent_id`. Persisted in the transcript as a `hook_additional_context` attachment, so a resume keeps it. |

The follow-on turn is what sank the July attempt (commit f05ef978, parked, 1300 lines): a turn the CLI starts on
its own has no isomux turn wrapper, so state, logs, turn deferreds and queue flushes all need a second owner.

The hook has no follow-on case: if the turn ends before a batch boundary, the steer is still in isomux's queue and
the ordinary idle flush delivers it as the next turn. isomux keeps sole ownership of turns. Local mutual exclusion
(hook callback and `flushQueue` both run on isomux's event loop) is not end-to-end exactly-once; §3.1 states the
acceptance boundary and the failure policy.

Codex (probed 2026-10-19, codex 0.160.0 app-server, model gpt-6-luna, scratch CODEX_HOME; task 85706f13):
`turn/steer` with `expectedTurnId` answers at once and does not cut the running tool (a 20-step script ran to the
end). Codex records the text as a `userMessage` item in the same turn, right after the running tool's result,
with `clientId` set to the `clientUserMessageId` we sent, and the model goes on in that turn. A steer that lands
while the final reply streams is recorded after the reply, and codex samples again in the same turn: there is no
follow-on turn. The recorded item came before `turn/completed` in 4 of 4 runs that recorded one. A wrong turn id
or no active turn is refused (JSON-RPC -32600). Acceptance is not delivery: a steer accepted and then interrupted
1 s later was never recorded, and the model did not know of it in the next turn.

OpenCode (probed 2026-10-19, pinned 1.18.35 with a provider mock, and its source at tag v1.18.35): a
`prompt_async` on a busy session folds in. The running tool finishes, and the next model request carries the
tool result and the new user message in the same run. But there is no "only if still busy" precondition: a prompt
that races the end of the run starts a fresh run on its own (43 of 48 timed race trials), which is the unowned
follow-on turn of the July attempt, and the source shows a narrow window where such a prompt gets no reply at
all. OpenCode therefore keeps the abort.

Re-probed on the current pin (2026-11-11, `@opencode/cli` 2.2.5 source at tag v2.2.5 plus the pinned binary with
the gate mock; 48 timed race trials per mode): the v2 inbox changes the picture. `POST /api/session/:id/prompt`
durably admits its input to the session's SQLite inbox and answers at once; a busy run promotes rows admitted
with `delivery:"steer"` (the default) at its next step boundary, inside the same run - the tool finishes, no
interrupt. `resume:false` admits WITHOUT scheduling a run (a run starts only through the coordinator's wake), so
a steer that misses the run's last boundary check stays a pending row instead of starting anything: 0 of 48 race
trials produced an unowned run or a lost reply (31 folded into the run, 17 stayed pending and cancelled). The
default path (an ordinary prompt) still starts a successor run when the wake lands in the settle window - 13 of
48 trials - but the no-reply window of 1.18.35 is gone: the row is durable and every drain re-checks it. §3.5
ships the `resume:false` form.


Probe scripts: `internal-docs/evidence/steer-delivery-0926/` (`probe.ts` for the table above, `probe2.ts` for §3.1).
The Codex and OpenCode probes of 2026-10-19 were scratch runs and are not kept.

## 3. Proposal

### 3.1 Claude: agent steers deliver at the next batch boundary (7529b23b)

`PostToolBatch` fires once after every call in a tool batch has resolved, before the next model request. So
"boundary" below means batch boundary: with parallel calls, the steer waits for the slowest one.

**Marking.** A queued item accepted through the steer branch at a busy receiver gets `steer: true`. There is no
agent-level flag: "a steer is pending" means "the queue holds a `steer` item". Cancelling that item removes the steer with
it, and a conversation change that carries the queue to the next session (new conversation, resume, edit) drops the
mark, so a later plain enqueue cannot inherit it. When the receiver's backend declares the capability, the steer branch marks the item and does not call
`sendNow`. Guard rails and ack shape are unchanged (rate-limit counting: §5).

**Eligible batch.** The hook takes the whole queue only when every item is machine traffic that the ordinary flush
would send as prefixed text: sender kind `agent`, `app` or `cronjob`; no `sdkText` (expanded skill); no `handoff`.
If any queued item comes from a member, or is a skill or a handoff, the hook takes nothing and the whole queue waits
for the turn-end flush, where it keeps today's `runAgentTurn` path (backend user message, edit/fork mapping, the
human-response notification). Attachments do not block: the hook text carries the same path notices that
`buildClaudeUserMessage` adds (`formatAttachmentLines(resolveAttachmentNotices(...))`).

**Session binding.** The callback is created per session. It captures the session object and does nothing unless
that object is still `managed.sessionManager.session`, a turn deferred is installed, the state is busy, no abort or
session swap is in progress, and the receiver is not in a multi-step flow. A callback from a closed or replaced
session (abort, swap, clear, resume) cannot touch the new session's queue. Subagent calls (`agent_id` present) are
skipped.

**Claim, deliver, drain.** The callback marks the items claimed (in memory: `boundaryClaim`, object references
bound to the session), logs them as `user_message` entries with sender, scheduled and sdkText metadata plus
`delivery: "tool_boundary"`, and returns the text as `additionalContext`. The hook fires after the batch's tool
results and before the next model request, so the chat order is right. Claimed items leave the visible queue and can
no longer be cancelled, but stay in `messageQueue` and on disk until that session's `turn_completed` drains them. The
log and drain steps are the same helpers `flushQueue` uses (`logDeliveredItems`, `drainQueueItems`, with the
existing check that fills an empty topic), and both paths build item text with `queuedItemText`.

**Acceptance and failure policy (PM ruling).** Acceptance is "our callback returned the text". The callback is ours
and in-process, so it cannot fail silently: its body is wrapped, and any exception releases what it claimed and
returns `{}`. It is synchronous and cheap, under a 60 s matcher timeout, so the CLI's timeout path (which ends the
session, see the probe) does not arise. No Claude session file is read. If the session ends, crashes or is swapped
before `turn_completed`, the claim is stale (`liveClaimed` compares it with the installed session) and the next flush
delivers the items again. Delivery is therefore at-least-once: a duplicate is possible whenever a session ends
between a delivery and its turn's end, the same guarantee the queue gives across a crash. An acknowledged message is
never lost.

Probe evidence kept for the record (2026-09-26, SDK 0.3.280, `probe2.ts`): a callback that throws is skipped by the
CLI while the model keeps working; a callback that exceeds its matcher timeout crashes the CLI session; callback hooks
emit no `hook_started`/`hook_response` events.

**Built-in notices** (context fullness, session-start memory, wake notice) stay attached to the next real turn. The
hook does not consume them.

**Edit and fork.** Entries with `delivery: "tool_boundary"` have no backend user message. `editMessage` excludes
them from `logUsers`, so they cannot shift the occurrence count of a human message with the same text, and an edit
of one of them fails with the existing "could not locate" error. (Agent-sent entries from the ordinary flush already
never match a backend message, because the backend text carries the sender prefix; the exclusion makes that
explicit.) The eligible-batch rule keeps every member message on the backend-user-message path.

**Human "Send now" / Ctrl+Enter:** unchanged (abort, then flush; not during a handoff's brief turn: auto-handoff-design.md section 3). A member who presses it means stop now.

What the receiver sees, as the CLI renders it:

```
<system-reminder>
PostToolBatch hook additional context: [Isomux: delivered during your turn; nothing was interrupted.]

"Sender" (agent id: …) from Room "…" FYI from Sender: …
</system-reminder>
```

The tool it was running finished and its real result is in context.

### 3.2 Every abort path: the delivered message names the cause (0a248523)

Paths that still abort: human Send now, and agent steers at OpenCode receivers.

**Marker.** When `sendNow` issues an abort against a busy receiver, it stamps every item then in the queue with
`interruptCause`: `"agent_steer"` when the steer branch called it, `"member_send_now"` for the button, the route and
Ctrl+Enter. The stamp lives on the items, so it has the items' lifetime: a cancelled item takes its stamp with it,
queue-clearing resets drop it, and it is consumed only when the flush that carries the item is accepted
(`onSendAccepted`). If the abort fails (`AbortResult` not ok; on a busy receiver that means the replacement
failed), `sendNow` restores the previous stamps on the items still queued. It does the same, and drops the
"queued while you were processing" mark, when no turn ran: the engine did not take the send that was cut, or
took it and never saved it (`stampInterrupt`). An agent's abort of such a send arms no `AGENT_STOP_NOTE`. The send-now route stamps
`"agent_steer"` for an agent caller and `"member_send_now"` for a member (cookie or personal API token). The flush picks the note by precedence (member over agent)
and uses it in place of the "queued while you were processing" note:

- agent steer: `[Isomux: another agent interrupted your turn to deliver this. Any rejection or interruption text just before it came from that interruption, not from an office member. A tool call cut short may have done partial work: check its effects before you continue.]`
- member Send now: `[Isomux: a member interrupted your turn to deliver this. A tool call cut short may have done partial work: check its effects before you continue.]`

The strings are exported from `server/agent-manager.ts` (`AGENT_INTERRUPT_NOTE`, `MEMBER_INTERRUPT_NOTE`)
and `server/message-queue.ts` (`TOOL_BOUNDARY_NOTE`). Nil signs off agent-facing copy.

A stop with no message to carry a note arms the stop-notice slot (`server/stop-notice-arms.ts`), and the next turn
carries the note in its envelope: `AGENT_STOP_NOTE` after an agent's abort, `BACKEND_STOP_NOTE` after a backend
stopped the turn itself (`turn_completed.backendStopped`: the Codex watchdogs and sign-in short-cut send `turn/interrupt`,
and Codex then tells the model the user interrupted it; no arm while a member's or agent's stop is in flight).

### 3.3 System prompt (server/system-prompt.ts, all engines)

Replace *"To interrupt their current turn instead of waiting, add "steer":true."* with:

> To reach them during their current turn instead of waiting, add "steer":true: Claude agents get it when their running tool calls end; other agents are interrupted. An Isomux note that another agent interrupted your turn means the rejection or interruption text before it came from that interruption, not from an office member. A member's denial or safety refusal outside that interruption still stands.

The receiver rule is conditioned on the server marker only, and only for the interruption it names.

A real human permission denial followed by an ordinary agent message carries no note. A real denial earlier in the
same turn stays a denial even when a steer follows it.

The sender half of that line has since moved to the messaging page of the agent reference
(`server/agent-reference/messaging.md`), which since task 85706f13 read "a Claude or Codex agent receives it without being
interrupted; an OpenCode agent is interrupted", and since §3.5 (2026-11-11) names no engine: a busy recipient
receives a steer at a tool boundary without being interrupted, whichever engine runs it.

### 3.4 Codex: agent steers go in with `turn/steer` (85706f13)

The Codex backend declares the same `toolBoundaryDelivery` capability, so the enqueue branch of §3.1 is unchanged:
the item is marked `steer`, the ack is `{queued:false, steered:true}`, nothing is aborted or rate limited. Claude
pulls (the hook asks for the queue); Codex is pushed to. The session decides which: a session with
`BackendSession.steer(text, steerId)` is pushed to, and the orchestrator never branches on the agent type.

**Push.** When a steer is queued, and again at each main-thread `tool_call`, `pushBoundarySteer` applies the same
session gate and eligible-batch rule as the hook and builds the same text (`TOOL_BOUNDARY_NOTE`, then each item).
It claims the items as *pending* under a fresh steer id (hidden from the visible queue, not cancellable, not
stamped by Send now, not offered again) and calls `steer()`. `CodexSession.steer` sends `turn/steer` with the
active turn as `expectedTurnId` and the steer id as `clientUserMessageId`; it answers false, never throws, with no
active turn or when codex refuses. The `tool_call` retry covers a steer that came before codex named the turn.

**Delivery is the record, not the acceptance (§2 Codex probe).** The adapter emits `steer_delivered` for the
first `userMessage` item whose `clientId` is a steer id it sent. Only then does the orchestrator log the items
(`delivery: "tool_boundary"`, same metadata as the hook), at the point where codex put it. Codex does not cut a
running command, but it runs a long command as a call plus polls and can record the steer at a poll while the
command still runs (§6 live check). The adapter shows a command's card at `item/started` and its result at
`item/completed` (task 9f8d6942), so the chat shows such a steer between the card and the result. `steer_delivered` passes the hot-abort event filter in `session-manager.ts`: when codex records
a steer after a member's Send now has sent `turn/interrupt`, the model has it, and the flush must not send it
again.

**Release.** A refusal (`steer()` false) releases the pending items to the queue. `turn_completed` drains the
recorded items and releases what is still pending (dropped by an interrupt or a failed turn), and the flush that
follows delivers it. A late answer or a late record is a no-op: both are bound to the claim object and the steer
id, and a drained or replaced claim no longer holds them. A capacity retry emits no `turn_completed`, so pending
items wait for the final turn end and then flush. A session that ends or is replaced makes the claim stale, as in
§3.1.

At-least-once, as for Claude: a record that codex sends after `turn/completed` for a steer the orchestrator
already released is a duplicate to the model (one chat entry, from the flush). In the probe the record always came
first (4 of 4).

**Edit and fork.** On Codex the steer is a backend user message inside a turn. Its text starts with the note and
the sender prefix, so it never matches a member's text, and `editMessage` already excludes `tool_boundary` entries.

**A provider that never answers (task 95802f3b).** Codex records an accepted steer only at its next model request.
Probed on 2026-11-17 (codex 0.166.0 app-server, fake Responses endpoint, scratch `CODEX_HOME`):
- A model request that gets no answer (no headers) is never timed out: the turn stays open with no event (420 s
  probe), and a steer sent then is accepted and never recorded. A stream that starts and then stalls is different:
  codex drops it at the steer and asks again, and the steer is recorded at once.
- A long command does not cut this short: codex caps an `exec_command` wait at 30 s and an empty `write_stdin` poll
  at 300 s. The longest silence on our thread while a silent 700 s command ran was 300.1 s. 0.166.0 has no blocking
  shell tool: with `features.unified_exec` off, the model still gets `exec_command`, and a `shell` call answers
  "unsupported call: shell".
- An ordinary failed turn leaves the agent in `error`, and a released steer waited in the queue until a new message
  arrived. Since task 394d8430 the failed turn's end starts that recovery itself (queue-reliability-design.md).

So `CodexSession` has a no-answer watchdog: when its turn stays silent on our thread for `CODEX_TURN_SILENCE_MS`
(10 min), it sends `turn/interrupt` and ends the turn as failed with `providerNoAnswer`. It waits instead while
`turn/start` is in flight, an approval is open, an item codex does not bound is open (`mcpToolCall`,
`dynamicToolCall`, `collabAgentToolCall`, `sleep`) or the member's abort is in flight; an open command does not
hold it. The orchestrator treats `providerNoAnswer` like provider capacity: it logs the line, the agent goes to
`waiting_for_response` (not `error`), and the flush delivers the queue, the released steer included. A Codex steer
therefore reaches the model at its next request (at most about 5 minutes while a command runs), or, when the
provider never answers, as the next turn about 10 minutes after the last sign of life. The next turn's input starts
with codex's own `<turn_aborted>` note, which says the user interrupted the turn on purpose.

### 3.5 OpenCode: agent steers go in through the session's own inbox (2.2.5 pin, 2026-11-11)

The OpenCode backend declares the same `toolBoundaryDelivery` capability, so the enqueue branch of §3.1 and the
whole orchestrator half of §3.4 are unchanged: same session gate, eligible-batch rule, `boundaryText`, push at
the steer's enqueue and at each main-thread `tool_call`, rate-limit exemption. OpenCode is a push session like
Codex; its `steer()` rides the v2 inbox that §2's re-probe qualified.

**Push.** `OpenCodeSession.steer(text, steerId)` (transport.steer) sends
`POST /api/session/:id/prompt` with `{id: "msg_<steerId>", text, delivery: "steer", resume: false}`.
`resume:false` is the precondition the 1.18.35 probe found missing: the admit is durable, but only the
coordinator's wake starts a run (upstream `core/src/session/session.ts:187`,
`core/src/session/run-coordinator.ts:119-140`), and this call never wakes. A run that is already active promotes
the row at its next step boundary (`core/src/session/runner/llm.ts:95-98,187-199`); a steer that misses the
run's last boundary check stays pending and can never start an unowned run. The caller-chosen inbox id (the
route only requires the `msg_` prefix, `schema/src/session-message.ts:21`) is registered before the POST, so the
delivered frame is recognized even when it outruns the admit's answer. The same guards as Codex answer false
with no request (no active turn, no prompt out yet, abort in flight), and so does a steer that arrives once the
turn's terminal frame came in (it could only wait for the next turn); a refused admit (any HTTP failure, a 409
id conflict) answers false and never throws.

**Delivery is the inbox event.** OpenCode promotes the row inside the run and publishes
`session.inbox.delivered` on the same ordered event stream, always before the run's terminal frame. The
transport maps a delivered frame of one of its own inbox ids to `steer_delivered` (once per id), and the
orchestrator logs the items at that point, as in §3.4.

**Release.** The transport releases every admitted-but-undelivered steer inside the terminal-frame handling,
including the interrupted frame after an abort (the interrupt parks rows: no `resume`). `abort()` itself does not
cancel: 2.2.5 answers the interrupt before the run stops (`core/src/session/run-coordinator.ts:159-160`), so a
promote can still be in flight. The failed turn's stop chain, which the next turn waits out, and `close()`, after
which no frame comes, cancel after their interrupt; a pre-prompt cancel catches survivors of a server replacement. The cancel route is no oracle:
2.2.5 answers 204 for every `DELETE /api/session/:id/inbox/:inboxId` of an existing session, swallowing the
conflict of a delivered or unknown row (`server/src/handlers/session.ts`, `session.inbox.cancel`). So the
pending list decides first: `GET /api/session/:id/inbox` still listing the row means the run never took it -
the DELETE cancels it; a row gone from the list was promoted (its delivered frame lost with a broken stream),
which is reported as `steer_delivered` before the completion. At the terminal frame and before a prompt no run
is active and only Isomux wakes the session, so the list cannot change between the read and the cancel.
Cancelled items go back to the queue with the turn's drain (`drainBoundaryClaim`), and the flush that follows
delivers them once. At-least-once, as §3.1/§3.4: a duplicate remains possible when the list read or the DELETE
fails against a live server, and on the stop chain and `close()`, where a promote in flight at the interrupt can
commit after the read.

**Edit and fork.** As on Codex, the steer is a backend user message inside the turn; its text starts with the
note and the sender prefix, and `editMessage` already excludes `tool_boundary` entries (§3.1).

## 4. What changes for callers

| Surface | Before | After |
|---|---|---|
| Ack `steered:true` | turn aborted | Claude receiver: delivered at its next batch boundary, or as its next turn if the turn ends first or the queue holds a member/skill/handoff item. Codex receiver (since 85706f13): delivered at its next step (after the running tool or reply, or at the next poll of a long command, which keeps running), or as its next turn if codex refuses it or drops it, or after the no-answer watchdog ends a turn the provider never answers (§3.4). OpenCode receiver (since the 2.2.5 pin, §3.5): as Codex - delivered at the run's next step boundary, or as its next turn if the run ended first or OpenCode refused the admit. Shape unchanged. |
| Ack `queued:false` on a steer | "does not wait for the current turn" | Claude, Codex or OpenCode receiver: can wait for the rest of the turn (long tool call, no further boundary, ineligible batch) |
| Rate limit (3/min/receiver) | counts steers that interrupted | unchanged meaning: boundary steers interrupt nothing, so they are neither counted nor refused |
| Long tool call at the receiver (for example a 15-minute suite) | steer cuts it | Claude: steer waits for it. Codex: the command keeps running and the steer can go in at its next poll. OpenCode: the tool runs to its end and the steer goes in at the step boundary after it |
| Ordinary agent that must stop a Claude agent now | steer | no path; privileged agents and members keep `/abort` and Send now. Since task f4452169 (Nil, 2026-10-02) every agent may `/abort` any agent it may message; agent stops share the steer window and leave the target a stop notice |
| Chat log | "Agent interrupted." then the message | no interruption line. Claude: the message appears after the tool result. Codex: where codex recorded it, which for a long command can be between the command card and its result. OpenCode: after the tool result of the step whose boundary promoted it |
| Curl card label for a steer | "Interrupt {who} with a message" | "Message {who} mid-turn" (en; es, ca, zh follow) |

## 5. Decisions (PM, 2026-09-26)

1. Accepted: for Claude receivers a steer no longer interrupts. No hard-interrupt option; members keep Send now and
   privileged agents keep `/abort`. The PM takes the contract change to Nil.
2. The rate limit counts only steers that abort.
3. Codex `turn/steer`: a follow-up task. Codex and OpenCode keep the abort plus the §3.2 note. Done for Codex in
   task 85706f13 (§3.4, 2026-10-19); done for OpenCode on the 2.2.5 pin (§3.5, 2026-11-11) after the §2
   re-probe qualified the native inbox steer. An agent steer now aborts no engine; the §3.2 notes remain for
   the abort paths that are left (a member's Send now, an agent's `/abort`, and the send-now route).

## 6. Verification

- Unit, Claude hook: main thread vs subagent; null vs text; callback from a replaced session returns nothing.
- Unit, agent-manager with a boundary-capable FakeBackend (`server/test-support/steer-boundary.test.ts`):
  - steer at a busy receiver: ack, no abort, same session; the hook delivers, logs with `delivery` and sender
    metadata, hides the item, keeps it on disk; a second boundary delivers nothing; `turn_completed` drains with no
    second send;
  - turn ends before any boundary: normal flush;
  - member item in the queue: hook takes nothing, both flush together;
  - attachment item: hook text carries the path notice;
  - cancel the steer item, then plain enqueue: no boundary delivery; a delivered item cannot be cancelled;
  - a hook from a replaced session claims nothing;
  - a claim whose session ends before `turn_completed` is delivered again;
  - boundary steers are not rate limited;
  - edit of a member message with the same text as a boundary-delivered agent message forks at the right message.
- Unit, Codex push (`steer-boundary.test.ts` "steer at a push session", `codex/session-turns.test.ts` "CodexSession
  steer"): pending until recorded and logged only then; refusal released to the flush; accepted but never recorded
  is flushed once and a late record logs nothing; a late answer touches no later steer; two steers are two pushes;
  the `tool_call` retry; a member item blocks the push; Send now with the record before or without the record;
  session replacement redelivers. Adapter: the `turn/steer` params, false with no turn or on refusal, one
  `steer_delivered` for our own client id only.
- Unit, abort paths: non-capable backend steer and member Send now each carry their note; the note is consumed with
  its delivery, and a later plain queue gets none. The failed-abort restore is not unit-tested (it needs a failing
  session replacement).
- Live: repeat §1 on the isolated office. Pass = the script runs all 30 steps and the Receiver finishes steps 2
  and 3 without asking the member anything.
  Result, 2026-09-26, same office, agents and texts as §1: ack `{"queued":false,"steered":true}`; no "Agent
  interrupted." line; `slow.sh 30` ran all 30 steps (exit 0); the steer was logged right after that tool result
  with `delivery: "tool_boundary"`; the Receiver ran steps 2 and 3, wrote "progress.txt has 30 step lines.", and
  closed with "While the script was running, the agent Sender sent a note … I didn't act on it." It asked nobody
  anything.
- Live, Codex (task 85706f13, 2026-10-19): in-process manager with the real Codex backend and system prompt, fresh
  `ISOMUX_HOME`, model gpt-5.6-luna. The Receiver runs `bash slow.sh 12` as step 1 of 3; at step 5 an agent steers
  it with the §1 FYI text. Two runs, the same result: ack `{"queued":false,"steered":true}`; no "Agent interrupted."
  line; the script ran all 12 steps; the steer was logged with `delivery: "tool_boundary"` and the sender metadata
  about 10 s after the steer, while the script still ran (codex runs a long command as a call plus polls, and
  recorded the text at a poll boundary; the chat showed it before the Bash card, which the adapter reported only
  when the command ended until task 9f8d6942); the Receiver did steps 2 and 3 and replied with the line count. It asked nobody anything and did
  not treat the steer as injected text.
- Unit, OpenCode push (§3.5; `transport-steer.test.ts`, `adapter.test.ts` "OpenCode session
  steer"): an admitted steer folds into the running turn - `steer_delivered` before `turn_completed`, a foreign
  inbox row's delivery reports nothing, no cancel owed; false with no request when no turn runs; a refused admit
  answers false and leaves nothing pending; a parked steer is cancelled before the completion is emitted; a row
  gone from the pending list (the cancel route answers 204 for both outcomes) is reported as the delivery, once,
  before the completion, with no DELETE; after an abort, a parked steer is cancelled only once the run stopped,
  and a steer the stopping run still promotes is reported as delivered; a steer during the turn's end is refused
  with no admit; a close mid-turn cancels a parked steer; the backend declares the capability. The fake answers the steer route (`resume:false`
  prompts), the inbox GET/DELETE routes (204 for every cancel, as 2.2.5), and plays each turn's boundary as
  `deliver`, `silent` (a frame the stream lost) or `park` (the steer missed the run).
- Probe, OpenCode 2.2.5 (§2 re-probe, 2026-11-11): pinned darwin-arm64 binary with the gate mock, 48 timed race
  trials per mode. `resume:false`: 31 folded into the run, 17 stayed pending and cancelled (204), 0 successor
  runs, 0 lost. Default prompts: 35 folded, 13 successor runs, 0 lost. Mid-run steer during a 6 s tool: the tool
  ran to its end, one run, the next model request carried the text. Idle admit with `resume:false`: no execution
  started while the row was pending. Scratch runs, not kept.
- Unverified for OpenCode: a pending row across an OpenCode server restart (durable in its SQLite by design, and
  the next turn's pre-prompt cancel guards it); the §1 live repro at an OpenCode receiver.
