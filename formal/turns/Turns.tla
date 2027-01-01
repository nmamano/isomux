-------------------------------- MODULE Turns --------------------------------
(***************************************************************************)
(* One agent's message queue and turn lifecycle (formal/turns/README.md).  *)
(*                                                                         *)
(* The office side copies server/agent-manager.ts (requestFlush,          *)
(* flushQueue, canDemote, releaseForEnvNow, sweepStuckFlushes,             *)
(* recoverQueueAfterFailedTurn, recoverGoneSession, resumeIdOrDrop),       *)
(* server/message-queue.ts (enqueueMessage, cancelQueued,                  *)
(* requeueUnsavedDelivery), server/agent-turn.ts (runAgentTurn),           *)
(* server/session-manager.ts (replaceWith, closeAndDrainSession, consume), *)
(* server/session-wake.ts and server/unsaved-delivery.ts. Each action      *)
(* names what it copies.                                                   *)
(*                                                                         *)
(* The engine side is what a backend process may do: take the input, run  *)
(* one tool call, save the conversation, end the turn, fail, stall, die.   *)
(*                                                                         *)
(* Time is not modelled. A step that waits for a timer (the watchdogs, the *)
(* failed-turn recovery) may happen at any point where its guard holds.    *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Msgs,         \* message ids
    AskMsgs,      \* the ones that answer an ask (a subset of Msgs)
    Sids,         \* session ids the engine may hand out
    MaxCrash,     \* server restarts in a run
    MaxFail,      \* engine failures in a run (error, send throw, death, stall)
    MaxMember,    \* member steps that cut a turn (Stop, settings, new conversation)
    MaxBg,        \* turns the engine starts on its own, and ends of its own input
    MaxCancel,    \* messages taken back by their sender
    MaxLag,       \* failed writes of agents.json or message-queues.json as a
                  \* session id is stored (a stop between the two writes
                  \* leaves the same files) or a cancel is
    MaxForced,    \* session replacements by the watchdog (its 5 min cooldown)
    OpenCode,     \* TRUE: the engine is OpenCode (shared-server loss and retry)
    Tells,        \* TRUE: the engine names its inputs and answers settleInputs;
                  \* FALSE: it cannot tell (no receipts, or a null answer)
    Watchdog,     \* arms of sweepStuckFlushes that run: SUBSET {"idle","forced","busy"}
    Bugs,         \* past bugs put back (README "Teeth")
    KnownGaps     \* gaps the board tracks; a property excuses only these

NoSid == "none"
\* The session id of a record whose process did not report its id yet.
Nameless == "nameless"

VARIABLES
    \* Durable: the message-queue store (one write for queue and unsaved),
    \* the agent record, turns-in-flight.json and the engine's own files.
    queue,        \* SUBSET Msgs: ManagedAgent.messageQueue
    wakeQ,        \* a restart wake (restart-wake.ts) waits in the queue
    unsaved,      \* SUBSET Msgs: ManagedAgent.unsavedDelivery.items
    unsavedSid,   \* the session id of that record
    recOpen,      \* that record's conversation is still the agent's
                  \* (UnsavedDelivery.open)
    nameLag,      \* message-queues.json still holds that record with no name
    undone,       \* messages a cancel took back whose removal never reached
                  \* message-queues.json (cancelIgnoresWrite only)
    diskId,       \* the agent's session id in agents.json (lastSessionId)
    resumeId,     \* in memory, sessionManager.sessionId: the session the next
                  \* wake resumes. NoSid while a fresh process has not reported
                  \* its id (Report)
    conv,         \* [Sids -> SUBSET Msgs]: what the engine saved per session
    file,         \* [Sids -> {"none","empty","full"}]: the engine's file
    used,         \* the session ids handed out so far
    turnRec,      \* turns-in-flight.json holds a record for the agent
    turnRecWake,  \* that record's turn was started by a restart wake
    cutDisk,      \* cutWork in agents.json (PersistedAgent.cutWork)
    \* In memory.
    state,        \* "idle" (idle, waiting_for_response), "busy" (thinking,
                  \* tool_executing), "error"
    proc,         \* the session bound to a live process, or NoSid
    gone,         \* proc resumed a session the engine has no conversation for
                  \* (it stays TRUE after GoneEnds, until the send refuses)
    swap,         \* replaceWith runs: the old process is closed, the new one not
                  \* installed yet (sessionManager.swapping): "none", or the
                  \* swap's kind: "edit" (a settings edit, which also takes
                  \* the agent out of error) or "keep" (every other swap)
    turn,         \* "none", "owned" (pendingTurn's turn) or "engine" (one the
                  \* engine runs on its own, ManagedAgent.engineTurn)
    tool,         \* a tool call of the running turn has no result yet
    toolDone,     \* the running turn had its tool call (at most one per turn)
    stalled,      \* the engine sends nothing more in this turn (SDK #333)
    tbatch,       \* the messages the running owned turn carries
    tsaved,       \* the engine saved tbatch
    retried,      \* OpenCode retried this turn on a replacement server
    pending,      \* sessionManager.pendingTurn is open
    waiter,       \* a waiter wrapped pendingTurn (the pre-da065287 pattern)
    fl,           \* the flush: "none", "wait" (requested, before the wake),
                  \* "prep" (beginTurn ran, before createTurnDeferred),
                  \* "send" (session.send in flight), "accepted" (the engine
                  \* took the input; onSendAccepted not run yet), "await"
                  \* (await turn)
    batch,        \* the flush's snapshot of the queue
    rerun,        \* FlushRun.rerun
    flCancel,     \* what moved turnCancelToken since the flush's runAgentTurn
                  \* began: "no", "stop" (a Stop) or "now" (a Send now or a
                  \* move) that left the process in place, or "swap" (any
                  \* other cancel)
    envStale,     \* an environment change marked the process
    released,     \* sessionManager.releasedReason: "none","idle","env","boot"
    notice,       \* the notice the next turn carries about a cut tool call:
                  \* "none","member","release","boot","settings","died"
    cutWork,      \* ManagedAgent.cutWork: a process end cut work, and no turn
                  \* took the notice of it. Never set by a Stop. In the model
                  \* only for a cut tool call, and at a boot
    failUsed,     \* failedTurnRecovery is not "none"
    recoverDue,   \* recoverQueueAfterFailedTurn is scheduled
    stopSent,     \* the server's stop ended the engine: only the boot follows
    \* Counters and ghosts.
    crashes, fails, memberActs, bgTurns, cancels, forced, lags,
    ended,      \* messages a conversation change ended with their conversation
    status,       \* [Msgs -> {"unsent","acked","cancelled"}]
    saves,        \* [Msgs -> Nat]: saves across every conversation
    dupWin,       \* [Msgs -> BOOLEAN]: a restart hit the accept window
    gapLost,      \* <<message, gap>>: lost on a path named in KnownGaps
    cutBy,        \* who cut the last open tool call: "none", "member", ...
    badRelease,   \* a release closed a process with a turn or a turn deferred
    badTell,      \* a turn started after a cut tool call with no notice
    falseAlarm,   \* a boot warned of a cut, and only a Stop or nothing cut work
    wrongBlame,   \* a notice blamed a member for a cut they did not make
    nowCut,       \* messages a Send now cut before the engine saved them
    sentCancelled, \* messages that reached the engine after their sender took them back
    reqErr,       \* messages a drop put back in the queue of an errored agent
    lostWake,     \* a boot sent no wake for a turn that the stop cut
    badStart      \* a recovery ran in a server that stops

office == <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec, turnRecWake,
            state, swap, pending, waiter, fl, batch, rerun, flCancel, envStale,
            released, notice, cutWork, failUsed, recoverDue>>
engine == <<conv, file, used, proc, gone, turn, tool, toolDone, stalled,
            tbatch, tsaved, retried>>
ghost == <<crashes, fails, memberActs, bgTurns, cancels, forced, status, saves, dupWin, gapLost,
           cutBy, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>
\* Only Report, CancelUnsaved, ConvChange and Restart write these; Quiet
\* covers every other step.
stored == <<recOpen, nameLag, undone, diskId, cutDisk, falseAlarm, lags, ended>>
\* Only StopKill, StopRecover and Restart write these.
stopVars == <<stopSent, lostWake, badStart>>
vars == <<office, engine, ghost, stored, stopVars>>
ghostButCut == <<crashes, fails, memberActs, bgTurns, cancels, forced,
                 status, saves, dupWin,
                 gapLost, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

-----------------------------------------------------------------------------
(* Helpers *)

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps
Cancelled == flCancel # "no"
SavedAnywhere(m) == \E s \in Sids : m \in conv[s]
ExcusedLoss(m) == \E g \in KnownGaps : <<m, g>> \in gapLost
\* Messages of the unsaved record that no conversation holds.
UnsavedOnly == {m \in unsaved : status[m] = "acked" /\ ~SavedAnywhere(m)}
Acked == {m \in Msgs : status[m] = "acked"}

\* No step but OfficeDrain and Restart runs between the engine taking the
\* input and onSendAccepted: session.send resolves, and its continuation
\* runs in the same microtask checkpoint.
Atomic == fl # "accepted"

\* The unsaved record belongs to the conversation the next wake resumes,
\* and the engine can be asked what it saved (unsettledUnsaved). An engine
\* that cannot tell leaves the record to the next turn end.
UnsavedHere ==
    Tells /\ unsaved # {} /\ unsavedSid # NoSid /\ unsavedSid = resumeId

\* flushStillWanted, without the context-sample and engine-turn waits. A
\* record of the conversation wants a flush too: the flush asks the engine
\* what it saved (FlushWait). Read in the step's first state.
Wanted(st, q, wq) == (q # {} \/ wq \/ UnsavedHere) /\ st = "idle"

\* requestFlush: a request while a flush runs sets its rerun; otherwise a
\* flush starts when it is wanted. Gives fl', rerun'.
Request(st, q, wq) ==
    IF fl # "none"
    THEN /\ rerun' = TRUE /\ UNCHANGED fl
    ELSE IF Wanted(st, q, wq)
         THEN /\ fl' = "wait" /\ rerun' = FALSE
         ELSE UNCHANGED <<fl, rerun>>

\* pickAutoResumeSessionId with dropUnresumableSession: the stored session
\* is resumed unless inspectStoredSession reads its file as empty. An
\* absent file reads as durable (its path is computed). An unpinned Claude
\* session that no folder and no store holds is dropped at the pick too: the
\* steps are those of GoneFail, so Drops leaves it out.
Drops(s) == s # NoSid /\ file[s] = "empty" /\ conv[s] = {} /\ ~Bug("noDropEmpty")

\* What continues a turn of the old conversation goes with it: a queued wake
\* does not reach another one (dropQueuedContinues).
WakeAfter(ends) == wakeQ /\ (~ends \/ Bug("wakeCarried"))

\* Ids for a new session: one never used, or one whose session holds
\* nothing and nothing points to (a bound: the engine never reuses an id,
\* and such a session can no longer be reached).
FreshSids ==
    {x \in Sids :
        \/ x \notin used
        \/ /\ conv[x] = {} /\ x # proc
           /\ (x = unsavedSid => unsaved = {})
           /\ x # diskId
           /\ (x = resumeId => Drops(x))}

\* requeueUnsavedDelivery for a dropped session s: the record of s goes back
\* to the queue.
RequeueFor(s) == unsavedSid = s /\ unsaved # {} /\ ~Bug("noRequeueUnsaved")

\* resumeIdOrDrop: the record goes back when its session is dropped, or when
\* the agent has no session and the record's process never reported one.
RequeueAt(s) ==
    \/ Drops(s) /\ RequeueFor(s)
    \/ s = NoSid /\ RequeueFor(Nameless)

\* The live process reported its session id (system_init).
Told == proc # NoSid /\ resumeId = proc
\* The record is the live process's (its session object, or its id).
Ours == proc # NoSid /\ (unsavedSid = proc \/ (unsavedSid = Nameless /\ ~Told))

\* agents.json gets the id x. After the last restart nothing reads the file.
Disk(x) == IF crashes < MaxCrash THEN x ELSE NoSid
SaveCut(x) == crashes < MaxCrash /\ x
\* A step that stores no session id. Its write of the queue or the record
\* also stores the record's name. OfficeDrain opens the record it writes
\* (recordUnsavedDelivery), and so does SendLate; a record that is gone is
\* not open.
QuietStore ==
    /\ recOpen' = (unsaved' # {} /\ (recOpen \/ (fl = "accepted" /\ fl' = "await"
                                               /\ unsaved' # unsaved)
                                           \/ (fl = "send" /\ fl' # "send"
                                               /\ batch # {}
                                               /\ batch \subseteq unsaved')))
    /\ UNCHANGED <<diskId, lags, ended, falseAlarm>>
    \* The end of a turn's record saves the agent first (clearTurnRecord). So
    \* do the send that takes the notice and the one that gives it back
    \* (runAgentTurn). An engine's own turn has a record too. A record goes at
    \* least 1 s after its turn, and a send that the turn's end cut is settled by
    \* then. Here the record goes at once, so its end saves the fact that this
    \* send still holds, and the end of the send saves what is true after it.
    /\ cutDisk' = IF \/ turnRec /\ ~turnRec'
                     \/ turn = "engine" /\ turn' # "engine"
                     \/ fl = "prep" /\ cutWork' # cutWork
                     \/ fl = "send" /\ (fl' # "send" \/ cutWork' # cutWork)
                  THEN SaveCut(cutWork' \/ (/\ fl = "send" /\ fl' = "send"
                                            /\ notice' \notin {"none", "member"}))
                  ELSE cutDisk
    /\ nameLag' = (nameLag /\ UNCHANGED <<queue, unsaved, unsavedSid>>)
    /\ undone' = IF UNCHANGED <<queue, unsaved, unsavedSid>> THEN undone ELSE {}
Quiet == QuietStore /\ UNCHANGED stopVars

\* The notice a cut tool call arms, by cause. a930bbf4: a release that cut
\* a call used to read as a member's rejection.
NoticeFor(cause) ==
    IF cause = "release" /\ Bug("memberCutCause") THEN "member" ELSE cause

\* A cut of the running turn by `cause`: records the cut when a tool call
\* was open, for the notice properties. A replacement reads it before the
\* close (restartCut, ownToolCallOpen) and arms the settings notice
\* (armSettingsNotice; restartWithNotice for an access change and for the
\* watchdog's recoverStalled). The close sets cutWork (teardown), and so does a
\* death (noteCutByDeath, engineDied). A Stop sets nothing, also when it
\* replaces the process: the engine's history tells of it. It hides no earlier
\* cut.
Cut(cause) ==
    IF turn # "none" /\ tool /\ ~(cause = "member" /\ cutBy \notin {"none", "member"})
    THEN /\ notice' = NoticeFor(cause) /\ cutBy' = cause
         /\ cutWork' = (cutWork \/ (IF cause = "member" THEN Bug("stopSetsCut")
                                   ELSE ~(cause = "settings" /\ Bug("editForgetsCut"))))
    ELSE UNCHANGED <<notice, cutWork, cutBy>>

\* The engine did not take the prompt: the notice waits for the next send, and
\* the fact comes back with it.
GiveBack ==
    cutWork' = (notice \notin {"none", "member"} /\ ~Bug("cutEndsAtSend"))

\* The process ends with the turn it runs; what the engine saved stays.
KillTurn ==
    /\ turn' = "none" /\ tool' = FALSE /\ toolDone' = FALSE
    /\ stalled' = FALSE /\ tbatch' = {} /\ tsaved' = FALSE /\ retried' = FALSE

\* The engine saves the running turn's input into the bound session.
SaveOf(s, ms) ==
    /\ conv' = [conv EXCEPT ![s] = @ \cup ms]
    /\ file' = [file EXCEPT ![s] = "full"]
    /\ saves' = [m \in Msgs |-> IF m \in ms THEN saves[m] + 1 ELSE saves[m]]

-----------------------------------------------------------------------------
Init ==
    /\ queue = {} /\ wakeQ = FALSE /\ unsaved = {} /\ unsavedSid = NoSid
    /\ recOpen = FALSE /\ nameLag = FALSE /\ undone = {} /\ diskId = NoSid /\ lags = 0 /\ ended = {}
    /\ resumeId = NoSid /\ conv = [s \in Sids |-> {}]
    /\ file = [s \in Sids |-> "none"] /\ used = {}
    /\ turnRec = FALSE /\ turnRecWake = FALSE
    /\ state = "idle" /\ proc = NoSid /\ gone = FALSE /\ swap = "none"
    /\ turn = "none" /\ tool = FALSE /\ toolDone = FALSE /\ stalled = FALSE
    /\ tbatch = {} /\ tsaved = FALSE /\ retried = FALSE
    /\ pending = FALSE /\ waiter = FALSE
    /\ fl = "none" /\ batch = {} /\ rerun = FALSE /\ flCancel = "no"
    /\ envStale = FALSE /\ released = "none" /\ notice = "none"
    /\ cutWork = FALSE /\ cutDisk = FALSE /\ falseAlarm = FALSE
    /\ failUsed = FALSE /\ recoverDue = FALSE
    /\ crashes = 0 /\ fails = 0 /\ memberActs = 0 /\ bgTurns = 0 /\ cancels = 0
    /\ forced = 0
    /\ status = [m \in Msgs |-> "unsent"] /\ saves = [m \in Msgs |-> 0]
    /\ dupWin = [m \in Msgs |-> FALSE] /\ gapLost = {} /\ reqErr = {}
    /\ cutBy = "none" /\ badRelease = FALSE /\ badTell = FALSE
    /\ wrongBlame = FALSE /\ nowCut = {} /\ sentCancelled = {}
    /\ stopSent = FALSE /\ lostWake = FALSE /\ badStart = FALSE

-----------------------------------------------------------------------------
(* Senders *)

\* enqueueMessage. An ask answer arrives only while its ask is open
\* (status "unsent"). An errored agent claims its recovery at once
\* (claimAutoResume: resumeIdOrDrop, then a replaced process).
Arrive(m) ==
    /\ Atomic /\ status[m] = "unsent"
    /\ status' = [status EXCEPT ![m] = "acked"]
    /\ IF state = "error"
       THEN LET s == resumeId
                back == IF RequeueAt(s) THEN unsaved ELSE {}
            IN
            /\ state' = "idle" /\ failUsed' = FALSE /\ recoverDue' = FALSE
            /\ proc' = NoSid /\ gone' = FALSE
            /\ queue' = queue \cup {m} \cup back
            /\ resumeId' = IF Drops(s) THEN NoSid ELSE s
            /\ IF RequeueAt(s)
               THEN unsaved' = {} /\ unsavedSid' = NoSid
               ELSE UNCHANGED <<unsaved, unsavedSid>>
            /\ wakeQ' = WakeAfter(Drops(s))
            /\ Request("idle", queue \cup {m} \cup back, wakeQ')
       ELSE /\ queue' = queue \cup {m} /\ UNCHANGED wakeQ
            /\ UNCHANGED <<state, failUsed, recoverDue, proc, gone, resumeId,
                           unsaved, unsavedSid>>
            /\ Request(state, queue \cup {m}, wakeQ)
    /\ UNCHANGED <<turnRec, turnRecWake, swap, pending, waiter, batch,
                   flCancel, envStale, released, notice, cutWork>>
    /\ UNCHANGED <<conv, file, used, turn, tool, toolDone, stalled, tbatch,
                   tsaved, retried>>
    /\ UNCHANGED <<crashes, cancels, forced, fails, memberActs, bgTurns, saves, dupWin, gapLost,
                   cutBy, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* cancelQueued: the sender takes a waiting message back. An ask answer
\* reopens its ask (de3b773c), so the member may answer again. A message
\* of the running flush's batch is refused (FlushRun.batch, b6cdff80).
MayCancel(m) ==
    /\ Atomic /\ m \in queue /\ status[m] = "acked" /\ cancels < MaxCancel
    /\ (fl \in {"prep", "send", "accepted", "await"} /\ m \in batch)
       => Bug("cancelInFlight")

TakeBack(m) ==
    /\ queue' = queue \ {m}
    /\ status' = [status EXCEPT ![m] =
                    IF m \in AskMsgs /\ ~Bug("cancelDropsAsk") THEN "unsent"
                    ELSE "cancelled"]

CancelRest ==
    /\ cancels' = cancels + 1
    /\ UNCHANGED <<wakeQ, unsaved, unsavedSid, resumeId, turnRec, turnRecWake,
                   state, swap, pending, waiter, fl, batch, rerun, flCancel,
                   envStale, released, notice, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED engine
    /\ UNCHANGED <<crashes, forced, fails, memberActs, bgTurns, saves, dupWin, gapLost,
                   cutBy, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

Cancel(m) == MayCancel(m) /\ TakeBack(m) /\ CancelRest

\* The write of message-queues.json fails: the cancel is refused, and the
\* message still waits. Before bb1adfc9 the sender read "cancelled" while the
\* file kept the message until the next write of the queue.
CancelUnsaved(m) ==
    /\ MayCancel(m) /\ CancelRest
    /\ crashes < MaxCrash /\ lags < MaxLag /\ lags' = lags + 1
    /\ IF Bug("cancelIgnoresWrite")
       THEN TakeBack(m) /\ undone' = undone \cup {m}
       ELSE UNCHANGED <<queue, status, undone>>
    /\ UNCHANGED <<recOpen, nameLag, diskId, cutDisk, falseAlarm, ended>>
    /\ UNCHANGED stopVars

-----------------------------------------------------------------------------
(* The flush (requestFlush, flushQueue, runAgentTurn) *)

\* flushQueue up to the batch: the wait for an open turn deferred (attach),
\* the re-check, the wake of a released agent, then beginTurn.
FlushWait ==
    /\ fl = "wait" /\ ~pending
    /\ IF ~Wanted(state, queue, wakeQ)
       THEN \* finally: no rerun was asked, or it is asked again
            /\ fl' = "none" /\ rerun' = FALSE
            /\ UNCHANGED <<state, proc, gone, resumeId, used, unsaved,
                           unsavedSid, queue, wakeQ, batch, file, released,
                           turnRec, turnRecWake, notice, cutWork>>
       ELSE IF proc = NoSid /\ swap # "none"
       THEN \* a swap drains: bail, its post-swap kick flushes again
            /\ fl' = "none" /\ rerun' = FALSE
            /\ UNCHANGED <<state, proc, gone, resumeId, used, unsaved,
                           unsavedSid, queue, wakeQ, batch, file, released,
                           turnRec, turnRecWake, notice, cutWork>>
       ELSE IF proc = NoSid
       THEN \* wake: resumeIdOrDrop, installSession, the reconcile of a
            \* resumed session's record, beginTurn
            LET s == resumeId
                drop == Drops(s)
                fresh == s = NoSid \/ drop
                rec == Tells /\ ~fresh /\ unsavedSid = s /\ unsaved # {}
                       /\ ~Bug("noReconcile")
                q2 == IF RequeueAt(s) THEN queue \cup unsaved
                      ELSE IF rec THEN queue \cup (unsaved \ conv[s]) ELSE queue
                wq2 == WakeAfter(drop)
            IN /\ fresh => FreshSids # {}
               /\ LET n == IF fresh THEN CHOOSE x \in FreshSids : TRUE ELSE s
                  IN /\ proc' = n /\ resumeId' = IF fresh THEN NoSid ELSE s
                     /\ used' = used \cup {n}
                     /\ gone' = (~fresh /\ conv[s] = {})
               /\ queue' = q2 /\ wakeQ' = wq2
               /\ IF RequeueAt(s) \/ rec
                  THEN unsaved' = {} /\ unsavedSid' = NoSid
                  ELSE UNCHANGED <<unsaved, unsavedSid>>
               \* a fresh conversation has no cut call to tell about
               /\ notice' = IF fresh THEN "none" ELSE notice
               /\ cutWork' = (~fresh /\ cutWork)
               /\ cutBy' = IF fresh THEN "none" ELSE cutBy
               /\ released' = "none"
               /\ file' = IF fresh
                          THEN [file EXCEPT ![CHOOSE x \in FreshSids : TRUE] = "none"]
                          ELSE file
               \* the engine saved the whole record: nothing to send
               /\ IF q2 = {} /\ ~wq2
                  THEN /\ fl' = "none" /\ rerun' = FALSE
                       /\ UNCHANGED <<state, batch, turnRec, turnRecWake>>
                  ELSE /\ fl' = "prep" /\ state' = "busy" /\ batch' = q2
                       /\ turnRec' = TRUE /\ turnRecWake' = wq2
                       /\ UNCHANGED rerun
       ELSE \* the live process: its turn that took the record is over
            LET rec == Tells /\ unsavedSid = proc /\ unsaved # {}
                       /\ turn = "none" /\ ~Bug("noReconcile")
                q2 == IF rec THEN queue \cup (unsaved \ conv[proc]) ELSE queue
            IN /\ queue' = q2
               /\ IF rec THEN unsaved' = {} /\ unsavedSid' = NoSid
                  ELSE UNCHANGED <<unsaved, unsavedSid>>
               /\ IF q2 = {} /\ ~wakeQ
                  THEN /\ fl' = "none" /\ rerun' = FALSE
                       /\ UNCHANGED <<state, batch, turnRec, turnRecWake>>
                  ELSE /\ fl' = "prep" /\ state' = "busy" /\ batch' = q2
                       /\ turnRec' = TRUE /\ turnRecWake' = wakeQ
                       /\ UNCHANGED rerun
               /\ UNCHANGED <<proc, gone, resumeId, used, file, released,
                              notice, cutWork, wakeQ>>
    /\ flCancel' = "no"
    /\ (proc # NoSid \/ ~Wanted(state, queue, wakeQ) \/ swap # "none") => UNCHANGED cutBy
    /\ UNCHANGED <<swap, pending, waiter, envStale, failUsed, recoverDue>>
    /\ UNCHANGED <<conv, turn, tool, toolDone, stalled, tbatch, tsaved, retried>>
    /\ UNCHANGED ghostButCut

\* A member's call starts a released session with no turn (session-wake.ts:
\* resumableForCall, startForCall, resumeStored). So does a settings edit: its
\* swap says nothing, and the next turn makes the text of the notice
\* (noteUntakenBackground). Only a process that the
\* office released, at rest, with nothing in the queue. The record waits for
\* the reconcile of the next flush, and the notice for the next turn.
EarlyStart ==
    /\ Atomic /\ proc = NoSid /\ swap = "none" /\ state = "idle" /\ ~pending
    /\ fl = "none" /\ queue = {} /\ ~wakeQ
    /\ released \in {"idle", "env", "boot"}
    /\ resumeId # NoSid /\ ~Drops(resumeId)
    /\ proc' = resumeId /\ used' = used \cup {resumeId}
    /\ gone' = (conv[resumeId] = {})
    /\ released' = "none"
    /\ notice' = IF Bug("earlyDropsNotice") THEN "none" ELSE notice
    /\ UNCHANGED cutWork
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, state, swap, pending, waiter, fl, batch, rerun,
                   flCancel, envStale, failUsed, recoverDue>>
    /\ UNCHANGED <<conv, file, turn, tool, toolDone, stalled, tbatch, tsaved,
                   retried>>
    /\ UNCHANGED ghost

\* A process at rest dies with its flush not started: the clean end of the
\* stream leaves the state, an error event moves it to error (consume). A
\* resumed process with no conversation ends so too.
IdleDies ==
    /\ Atomic /\ proc # NoSid /\ turn = "none" /\ ~pending /\ fl = "none"
    /\ state = "idle" /\ swap = "none" /\ (gone \/ fails < MaxFail)
    /\ fails' = IF gone THEN fails ELSE fails + 1
    /\ proc' = NoSid /\ gone' = FALSE
    /\ state' \in {"idle", "error"}
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, swap, pending, waiter, fl, batch, rerun,
                   flCancel, envStale, released, notice, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED <<conv, file, used, turn, tool, toolDone, stalled, tbatch,
                   tsaved, retried>>
    /\ UNCHANGED <<crashes, cancels, forced, memberActs, bgTurns, status, saves,
                   dupWin, gapLost, cutBy, badRelease, badTell, wrongBlame,
                   nowCut, sentCancelled, reqErr>>

\* The end of a flush (its finally): a rerun requests the next one.
Finish(st, q, wq, r) ==
    IF r /\ Wanted(st, q, wq)
    THEN fl' = "wait" /\ rerun' = FALSE
    ELSE fl' = "none" /\ rerun' = FALSE

\* runAgentTurn's pre-send checkpoint, then createTurnDeferred. A cancel
\* before it throws SessionSwappedError: the items stay queued, rerun.
FlushSend ==
    /\ fl = "prep"
    /\ IF Cancelled
       THEN /\ Finish(state, queue, wakeQ, TRUE)
            /\ UNCHANGED <<pending, batch>>
       ELSE /\ fl' = "send" /\ pending' = TRUE
            /\ UNCHANGED <<rerun, batch>>
    /\ flCancel' = "no"
    \* the prompt tells of the cut. Until the turn ends, its record says so too
    /\ cutWork' = (cutWork /\ (Cancelled \/ notice = "none"))
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, state, swap, waiter, envStale, released, notice,
                   failUsed, recoverDue>>
    /\ UNCHANGED engine
    /\ UNCHANGED ghost

\* session.send resolves: the engine takes the batch and the turn starts.
\* The notice of a cut tool call goes with it.
EngineAccept ==
    /\ fl = "send" /\ proc # NoSid /\ turn = "none" /\ ~Cancelled
    /\ fl' = "accepted"
    /\ turn' = "owned" /\ tbatch' = batch /\ tsaved' = FALSE
    /\ tool' = FALSE /\ toolDone' = FALSE /\ stalled' = FALSE /\ retried' = FALSE
    /\ badTell' = (badTell \/ (cutBy # "none" /\ notice = "none"))
    /\ wrongBlame' = (wrongBlame \/ (notice = "member" /\ cutBy # "member"))
    /\ sentCancelled' = sentCancelled \cup
                         {m \in batch : status[m] \in {"cancelled", "unsent"}}
    /\ notice' = "none" /\ cutBy' = "none"
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, state, swap, pending, waiter, batch, rerun,
                   flCancel, envStale, released, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED <<conv, file, used, proc, gone>>
    /\ UNCHANGED <<crashes, cancels, forced, fails, memberActs, bgTurns, status, saves, dupWin,
                   gapLost, badRelease, nowCut, reqErr>>

\* The engine took the batch, and a Stop or a Send now came before
\* session.send resolved (OpenCode: the stop comes while the prompt request
\* is out). The turn has ended already, so none starts here. The engine
\* saved the input or never takes it (BackendSession.settleInputs).
\* OfficeDrain follows. A send whose process a swap closed ends in SendLost.
EngineAcceptLate ==
  \E save \in BOOLEAN :
    /\ fl = "send" /\ flCancel \in {"stop", "now"} /\ proc # NoSid /\ turn = "none"
    /\ fl' = "accepted"
    /\ IF save THEN SaveOf(proc, batch) ELSE UNCHANGED <<conv, file, saves>>
    /\ badTell' = (badTell \/ (cutBy # "none" /\ notice = "none"))
    /\ wrongBlame' = (wrongBlame \/ (notice = "member" /\ cutBy # "member"))
    /\ sentCancelled' = sentCancelled \cup
                         {m \in batch : status[m] \in {"cancelled", "unsent"}}
    /\ notice' = "none" /\ cutBy' = "none"
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, state, swap, pending, waiter, batch, rerun,
                   flCancel, envStale, released, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED <<used, proc, gone, turn, tool, toolDone, stalled, tbatch,
                   tsaved, retried>>
    /\ UNCHANGED <<crashes, cancels, forced, fails, memberActs, bgTurns, status, dupWin,
                   gapLost, badRelease, nowCut, reqErr>>

\* session.send rejects: the process could not take the input. runAgentTurn
\* rejects its own deferred - but before da065287 only when no waiter had
\* wrapped it, so a wrapped one was never settled. A send whose process is
\* gone or whose turn was cancelled ends in SendLost or SendRefused.
SendThrow ==
    /\ fl = "send" /\ proc # NoSid /\ ~Cancelled /\ fails < MaxFail
    /\ fails' = fails + 1
    /\ pending' = (Bug("wrapWake") /\ waiter)
    /\ state' = "error" /\ recoverDue' = TRUE
    /\ Finish("error", queue, wakeQ, FALSE)
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, swap, waiter, batch, flCancel, envStale,
                   released, notice, failUsed>>
    /\ GiveBack
    /\ UNCHANGED engine
    /\ UNCHANGED <<crashes, cancels, forced, memberActs, bgTurns, status, saves, dupWin, gapLost,
                   cutBy, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* The send goes to a process that is gone or a token that moved: it
\* rejects. A cancel (SessionSwappedError) asks a rerun; a dead process
\* is a failed turn (ownedTurnFailure). A cancel after the process died
\* wins too (streamEndToken). Not counted as a failure: the step that ended
\* the process was.
SendLost ==
    /\ fl = "send" /\ (Cancelled \/ (proc = NoSid /\ ~gone))
    /\ IF Cancelled
       THEN /\ Finish(state, queue, wakeQ, TRUE)
            /\ pending' = FALSE
            /\ UNCHANGED <<state, recoverDue>>
       ELSE /\ Finish("error", queue, wakeQ, FALSE)
            /\ pending' = (Bug("wrapWake") /\ waiter)
            /\ state' = "error" /\ recoverDue' = TRUE
    /\ flCancel' = "no"
    /\ GiveBack
    /\ gone' = (gone /\ proc # NoSid)
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, swap, waiter, batch, envStale, released, notice,
                   failUsed>>
    /\ UNCHANGED <<conv, file, used, proc, turn, tool, toolDone, stalled,
                   tbatch, tsaved, retried>>
    /\ UNCHANGED ghost

\* onSendAccepted (drainQueueItems) and recordUnsavedDelivery, one store
\* write. A record of another session is replaced. After a Stop during the
\* send no record is written: the stopped message is not sent again.
OfficeDrain ==
    /\ fl = "accepted"
    /\ fl' = "await"
    /\ queue' = queue \ batch
    /\ wakeQ' = FALSE
    /\ LET unsavedNow == {m \in batch : status[m] = "acked" /\ ~SavedAnywhere(m)}
       IN gapLost' = IF flCancel = "stop"
                     THEN gapLost \cup {<<m, "stopEnds">> : m \in unsavedNow}
                     ELSE gapLost
    \* recordUnsavedDelivery: no items, no record change
    /\ IF batch = {} \/ flCancel = "stop"
          \/ (flCancel = "now" /\ Bug("lateNoRecord"))
       THEN UNCHANGED <<unsaved, unsavedSid>>
       ELSE IF Ours
       THEN /\ unsaved' = unsaved \cup batch /\ UNCHANGED unsavedSid
       ELSE /\ unsaved' = batch /\ unsavedSid' = IF Told THEN proc ELSE Nameless
    /\ UNCHANGED <<resumeId, turnRec, turnRecWake, state, swap, pending, waiter,
                   batch, rerun, flCancel, envStale, released, notice, cutWork, failUsed,
                   recoverDue>>
    /\ UNCHANGED engine
    /\ UNCHANGED <<crashes, cancels, forced, fails, memberActs, bgTurns, status, saves, dupWin,
                   cutBy, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* await turn: the deferred settled (resolved or rejected); the finally.
FlushAwait ==
    /\ fl = "await" /\ ~pending
    /\ Finish(state, queue, wakeQ, rerun \/ Cancelled)
    /\ flCancel' = "no"
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, state, swap, pending, waiter, batch, envStale,
                   released, notice, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED engine
    /\ UNCHANGED ghost

\* A waiter attaches to the open deferred: flushQueue's handoff wait or
\* tryHotAbort. Before da065287 it replaced pendingTurn with a wrapper.
Attach ==
    /\ Atomic /\ pending /\ ~waiter /\ Bug("wrapWake")
    /\ waiter' = TRUE
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, state, swap, pending, fl, batch, rerun,
                   flCancel, envStale, released, notice, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED engine
    /\ UNCHANGED ghost

-----------------------------------------------------------------------------
(* The engine *)

\* system_init: the process reports its session id. The office stores it in
\* the record (bindUnsavedSessionId, message-queues.json), then on the agent
\* (persistAll, agents.json). Either write may fail. What the engine saved
\* before the report counts from here: a conversation the office never heard
\* of is not the agent's.
Report ==
  \E agentsOk, queueOk \in BOOLEAN :
    /\ UNCHANGED stopVars
    /\ Atomic /\ proc # NoSid /\ resumeId = NoSid
    /\ LET failed == (IF agentsOk THEN 0 ELSE 1) + (IF queueOk THEN 0 ELSE 1)
       IN /\ failed > 0 => (crashes < MaxCrash /\ lags + failed <= MaxLag)
          /\ lags' = lags + failed
    /\ ~queueOk => unsavedSid = Nameless
    /\ resumeId' = proc
    /\ unsavedSid' = IF unsavedSid = Nameless THEN proc ELSE unsavedSid
    /\ nameLag' = ~queueOk /\ UNCHANGED recOpen
    \* the queue is written only when the record takes the id
    /\ undone' = IF queueOk /\ unsavedSid = Nameless THEN {} ELSE undone
    /\ diskId' = IF agentsOk THEN Disk(proc) ELSE diskId
    /\ cutDisk' = IF agentsOk THEN SaveCut(cutWork) ELSE cutDisk
    /\ UNCHANGED falseAlarm
    /\ IF tsaved THEN SaveOf(proc, tbatch) ELSE UNCHANGED <<conv, file, saves>>
    /\ UNCHANGED <<queue, wakeQ, unsaved, turnRec, turnRecWake, state, swap,
                   pending, waiter, fl, batch, rerun, flCancel, envStale,
                   released, notice, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED <<used, proc, gone, turn, tool, toolDone, stalled, tbatch,
                   tsaved, retried>>
    /\ UNCHANGED <<crashes, cancels, forced, fails, memberActs, bgTurns, status, dupWin,
                   gapLost, cutBy, badRelease, badTell, wrongBlame, nowCut,
                   sentCancelled, reqErr, ended>>

\* An engine step the office handles as an event waits for the
\* microtask checkpoint (Atomic). A file write does not.
Live == proc # NoSid /\ ~stalled /\ Atomic
Writes == proc # NoSid /\ ~stalled

\* One tool call per turn.
\* Claude writes the user line when it takes the input off its queue,
\* before its API request (probe of 2026-12-03, README "Known gaps"), so
\* its owned turn calls no tool before the save. OpenCode is not probed.
ToolStart ==
    /\ Live /\ Told /\ turn # "none" /\ ~tool /\ ~toolDone /\ ~gone
    /\ turn = "owned" => (tsaved \/ OpenCode)
    /\ tool' = TRUE
    /\ UNCHANGED <<conv, file, used, proc, gone, turn, toolDone, stalled,
                   tbatch, tsaved, retried>>
    /\ UNCHANGED office /\ UNCHANGED ghost

ToolEnd ==
    /\ Live /\ tool
    /\ tool' = FALSE /\ toolDone' = TRUE
    /\ UNCHANGED <<conv, file, used, proc, gone, turn, stalled, tbatch, tsaved,
                   retried>>
    /\ UNCHANGED office /\ UNCHANGED ghost

\* The engine writes the turn's input to its conversation file. Claude
\* writes it some time after it took the input.
EngineSave ==
    /\ Writes /\ turn = "owned" /\ ~tsaved /\ ~gone
    /\ IF Told THEN SaveOf(proc, tbatch) ELSE UNCHANGED <<conv, file, saves>>
    /\ tsaved' = TRUE
    /\ UNCHANGED <<used, proc, gone, turn, tool, toolDone, stalled, tbatch,
                   retried>>
    /\ UNCHANGED office
    /\ UNCHANGED <<crashes, cancels, forced, fails, memberActs, bgTurns, status, dupWin, gapLost,
                   cutBy, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* The engine makes its file before any conversation line is in it
\* (5d8e6cd4: a process killed in its first turn leaves such a file).
EngineMakeFile ==
    /\ Writes /\ file[proc] = "none" /\ ~gone
    /\ file' = [file EXCEPT ![proc] = "empty"]
    /\ UNCHANGED <<conv, used, proc, gone, turn, tool, toolDone, stalled,
                   tbatch, tsaved, retried>>
    /\ UNCHANGED office /\ UNCHANGED ghost

\* turn_completed: the deferred resolves, the unsaved record of this
\* session is cleared (clearUnsavedDeliveryOnTurnEnd), the agent goes idle
\* and updateState's trigger requests a flush. Messages in a record of this
\* session that the engine never saved are lost here.
TurnComplete ==
    /\ Live /\ Told /\ turn = "owned" /\ ~tool /\ ~gone
    /\ IF tsaved THEN UNCHANGED <<conv, file, saves>> ELSE SaveOf(proc, tbatch)
    /\ KillTurn
    /\ pending' = FALSE /\ waiter' = FALSE
    /\ state' = "idle" /\ failUsed' = FALSE /\ turnRec' = FALSE
    /\ LET cleared == unsavedSid = proc
           lost == {m \in unsaved \ tbatch :
                      status[m] = "acked" /\ m \notin conv[proc]
                      /\ \A s \in Sids \ {proc} : m \notin conv[s]}
       IN /\ IF cleared THEN unsaved' = {} /\ unsavedSid' = NoSid
                        ELSE UNCHANGED <<unsaved, unsavedSid>>
          /\ gapLost' = IF cleared
                        THEN gapLost \cup {<<m, IF Tells THEN "unsavedOnResume"
                                                    ELSE "cannotTell">> : m \in lost}
                        ELSE gapLost
    /\ Request("idle", queue, wakeQ)
    /\ UNCHANGED <<queue, wakeQ, resumeId, turnRecWake, swap, batch, flCancel,
                   envStale, released, notice, cutWork, recoverDue>>
    /\ UNCHANGED <<used, proc, gone>>
    /\ UNCHANGED <<crashes, cancels, forced, fails, memberActs, bgTurns, status, dupWin, cutBy,
                   badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* An error event: the deferred is rejected, the agent goes to error and
\* the failed-turn recovery is scheduled. The unsaved record stays.
TurnError ==
    /\ Live /\ turn = "owned" /\ ~gone /\ fails < MaxFail /\ (tsaved => Told)
    /\ fails' = fails + 1
    /\ KillTurn
    /\ pending' = FALSE /\ waiter' = FALSE
    /\ state' = "error" /\ recoverDue' = TRUE /\ turnRec' = FALSE
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRecWake,
                   swap, fl, batch, rerun, flCancel, envStale, released, notice, cutWork,
                   failUsed>>
    /\ UNCHANGED <<conv, file, used, proc, gone>>
    /\ UNCHANGED <<crashes, cancels, forced, memberActs, bgTurns, status, saves, dupWin, gapLost,
                   cutBy, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* The engine has no conversation for the resumed session ("No
\* conversation found"): recoverGoneSession drops the id, sends the
\* session's unsaved messages again and starts a fresh session. Before
\* 81fb372d7 the agent went to error and resumed the same id again.
GoneFail ==
    /\ Atomic /\ proc # NoSid /\ gone /\ turn = "owned"
    /\ KillTurn
    /\ pending' = FALSE /\ waiter' = FALSE /\ turnRec' = FALSE
    /\ IF Bug("noDropEmpty")
       THEN /\ state' = "error" /\ recoverDue' = TRUE
            /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, proc,
                           gone, fl, rerun>>
       ELSE /\ state' = "idle" /\ recoverDue' = FALSE
            /\ proc' = NoSid /\ gone' = FALSE /\ resumeId' = NoSid
            /\ wakeQ' = WakeAfter(TRUE)
            /\ IF RequeueFor(proc)
               THEN /\ queue' = queue \cup unsaved
                    /\ unsaved' = {} /\ unsavedSid' = NoSid
               ELSE UNCHANGED <<queue, unsaved, unsavedSid>>
            /\ Request("idle", IF RequeueFor(proc) THEN queue \cup unsaved
                               ELSE queue, wakeQ')
    /\ UNCHANGED <<turnRecWake, swap, batch, flCancel, envStale,
                   released, notice, cutWork, failUsed>>
    /\ UNCHANGED <<conv, file, used>>
    /\ UNCHANGED ghost

\* The resumed process has no conversation for its session, so its stream
\* ends while session.send is in flight (consume). On Codex the send's own
\* refusal follows (SendRefused); on Claude the send resolves (SendLate).
GoneEnds ==
    /\ fl = "send" /\ proc # NoSid /\ gone /\ pending
    /\ proc' = NoSid
    /\ pending' = FALSE /\ waiter' = FALSE
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, state, swap, fl, batch, rerun, flCancel,
                   envStale, released, notice, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED <<conv, file, used, gone, turn, tool, toolDone, stalled,
                   tbatch, tsaved, retried>>
    /\ UNCHANGED ghost

\* session.send refuses before the engine took the input: it has no
\* conversation for the resumed session (StoredSessionNotFoundError with
\* beforeSend). recoverGoneSession, as in GoneFail; the batch never left
\* the queue. A cancel wins over the refusal (SendLost). Before b4532776 a
\* refusal after the stream's end left the agent busy with no turn.
SendRefused ==
    /\ fl = "send" /\ gone /\ ~Cancelled
    /\ pending' = (Bug("wrapWake") /\ waiter)
    /\ IF Bug("noDropEmpty")
       THEN /\ state' = "error" /\ recoverDue' = TRUE
            /\ gone' = (proc # NoSid)
            /\ Finish("error", queue, wakeQ, FALSE)
            /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, proc,
                           turnRec>>
       ELSE LET s == resumeId
                q2 == IF RequeueFor(s) THEN queue \cup unsaved ELSE queue
                st == IF Bug("goneStaysBusy") /\ proc = NoSid THEN state
                      ELSE "idle"
            IN /\ state' = st /\ recoverDue' = FALSE
               /\ turnRec' = (st = "busy" /\ turnRec)
               /\ proc' = NoSid /\ gone' = FALSE /\ resumeId' = NoSid
               /\ queue' = q2 /\ wakeQ' = WakeAfter(TRUE)
               /\ IF RequeueFor(s) THEN unsaved' = {} /\ unsavedSid' = NoSid
                  ELSE UNCHANGED <<unsaved, unsavedSid>>
               /\ Finish(st, q2, wakeQ', TRUE)
    /\ UNCHANGED <<turnRecWake, swap, waiter, batch, flCancel, envStale,
                   released, notice, failUsed>>
    /\ UNCHANGED <<conv, file, used, turn, tool, toolDone, stalled, tbatch,
                   tsaved, retried>>
    /\ GiveBack
    /\ UNCHANGED ghost

\* session.send resolves after the process ended on its own (Claude: the CLI
\* gives its answer and exits while the send waits for the MCP servers). The
\* office drains the batch and records it under the agent's conversation in
\* one store write, though no process is left (runAgentTurn), and then handles
\* the turn's rejection: a gone session as in SendRefused, with the batch out
\* of the record again; a dead process as in SendLost. No engine got the
\* notice, so it stays. Before 41084243 the batch had no record. A cancel
\* wins (SendLost).
SendLate ==
    /\ fl = "send" /\ proc = NoSid /\ ~Cancelled
    /\ LET s == resumeId
           sid == IF s = NoSid THEN Nameless ELSE s
           lost == \/ gone /\ Bug("lateGoneNoRecord")
                   \/ ~gone /\ Bug("lateDeadNoRecord")
           none == batch = {} \/ lost
           rec == IF none THEN unsaved
                  ELSE IF s # NoSid /\ unsavedSid = s THEN unsaved \cup batch
                  ELSE batch
           rsid == IF none THEN unsavedSid ELSE sid
           left == queue \ batch
           back == rsid = s /\ rec # {} /\ ~Bug("noRequeueUnsaved")
           q2 == IF back THEN left \cup rec ELSE left
       IN IF gone /\ ~Bug("noDropEmpty")
          THEN /\ state' = "idle" /\ recoverDue' = FALSE /\ turnRec' = FALSE
               /\ resumeId' = NoSid
               /\ queue' = q2
               /\ IF back THEN unsaved' = {} /\ unsavedSid' = NoSid
                  ELSE unsaved' = rec /\ unsavedSid' = rsid
               /\ Finish("idle", q2, FALSE, TRUE)
          ELSE /\ state' = "error" /\ recoverDue' = TRUE
               /\ queue' = left /\ unsaved' = rec /\ unsavedSid' = rsid
               /\ Finish("error", left, FALSE, FALSE)
               /\ UNCHANGED <<resumeId, turnRec>>
    /\ wakeQ' = FALSE /\ gone' = FALSE
    /\ pending' = (Bug("wrapWake") /\ waiter)
    /\ UNCHANGED <<turnRecWake, swap, waiter, batch, flCancel, envStale,
                   released, notice, failUsed>>
    /\ UNCHANGED <<conv, file, used, proc, turn, tool, toolDone, stalled,
                   tbatch, tsaved, retried>>
    /\ GiveBack
    /\ UNCHANGED ghost

\* The process ends with no event (consume, the clean end). An open deferred
\* is rejected with no state change: its caller's catch goes to error, and
\* the failed-turn recovery follows. During the send, that catch waits for
\* the send (SendLost, SendLate). With no deferred open, a busy agent goes to idle,
\* which requests a flush, and a flush before its send is cancelled
\* (da065287 layer 1). The next wake marks the gap. A process with no
\* conversation for its session answers that first (GoneFail, GoneEnds).
StreamEnds ==
    /\ Atomic /\ proc # NoSid /\ ~gone /\ fails < MaxFail
    /\ fails' = fails + 1
    /\ proc' = NoSid /\ gone' = FALSE
    /\ KillTurn
    /\ Cut("died")
    /\ IF Bug("noCleanEndSettle")
       THEN UNCHANGED <<pending, waiter, state, fl, rerun, flCancel, turnRec,
                        recoverDue>>
       ELSE /\ pending' = FALSE /\ waiter' = FALSE
            /\ flCancel' = IF Cancelled \/ fl = "prep" THEN "swap" ELSE "no"
            /\ IF pending /\ fl = "await"
               THEN /\ state' = "error" /\ recoverDue' = TRUE
                    /\ turnRec' = FALSE
                    /\ UNCHANGED <<fl, rerun>>
               ELSE /\ UNCHANGED <<recoverDue, turnRec>>
                    /\ IF (pending /\ fl = "send") \/ state # "busy"
                       THEN UNCHANGED <<state, fl, rerun>>
                       ELSE state' = "idle" /\ Request("idle", queue, wakeQ)
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRecWake,
                   swap, batch, envStale, released, failUsed>>
    /\ UNCHANGED <<conv, file, used>>
    /\ UNCHANGED <<crashes, cancels, forced, memberActs, bgTurns, status, saves, dupWin, gapLost,
                   badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* After a tool result the engine sends nothing more: no turn end, no
\* error (Agent SDK #333, aa39c87f). Only after a result: a stall with an
\* open call is a long tool call, which nothing may cut.
Stall ==
    /\ Live /\ turn = "owned" /\ toolDone /\ ~tool /\ fails < MaxFail
    /\ fails' = fails + 1 /\ stalled' = TRUE
    /\ UNCHANGED <<conv, file, used, proc, gone, turn, tool, toolDone, tbatch,
                   tsaved, retried>>
    /\ UNCHANGED office
    /\ UNCHANGED <<crashes, cancels, forced, memberActs, bgTurns, status, saves, dupWin, gapLost,
                   cutBy, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* OpenCode's shared server stops answering. A turn that had no effect
\* (nothing saved, no tool call) and was not retried runs once more on
\* the replacement; any other turn fails (task 824be3df).
ServerLost ==
    /\ OpenCode /\ Live /\ turn = "owned" /\ fails < MaxFail
    /\ fails' = fails + 1
    /\ IF ~retried /\ ~tool /\ ~toolDone /\ (~tsaved \/ Bug("retryAfterEffect"))
       THEN /\ retried' = TRUE /\ tsaved' = FALSE
            /\ UNCHANGED <<turn, tool, toolDone, stalled, tbatch, pending,
                           waiter, state, recoverDue, turnRec,
                           notice, cutWork, cutBy>>
       ELSE /\ KillTurn /\ Cut("died")
            /\ pending' = FALSE /\ waiter' = FALSE
            /\ state' = "error" /\ recoverDue' = TRUE /\ turnRec' = FALSE
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRecWake,
                   swap, fl, batch, rerun, flCancel, envStale, released,
                   failUsed>>
    /\ UNCHANGED <<conv, file, used, proc, gone>>
    /\ UNCHANGED <<crashes, cancels, forced, memberActs, bgTurns, status, saves, dupWin, gapLost,
                   badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* Background work ends and Claude starts a turn of its own. Since
\* bffe3153 the desk shows it busy, so messages wait for it; before
\* a930bbf4 the agent stayed idle through it.
EngineOwnTurn ==
    /\ ~OpenCode /\ Live /\ turn = "none" /\ ~pending /\ state = "idle"
    /\ fl \in {"none"} /\ conv[proc] # {} /\ bgTurns < MaxBg /\ ~gone
    /\ bgTurns' = bgTurns + 1
    /\ turn' = "engine" /\ tool' = FALSE /\ toolDone' = FALSE
    /\ state' = IF Bug("releaseEngineTurn") THEN "idle" ELSE "busy"
    /\ UNCHANGED <<conv, file, used, proc, gone, stalled, tbatch, tsaved,
                   retried>>
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, swap, pending, waiter, fl, batch, rerun,
                   flCancel, envStale, released, notice, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED <<crashes, cancels, forced, fails, memberActs, status, saves, dupWin, gapLost,
                   cutBy, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

EngineOwnEnd ==
    /\ Live /\ turn = "engine" /\ ~tool
    /\ KillTurn
    /\ state' = IF state = "busy" THEN "idle" ELSE state
    /\ Request(IF state = "busy" THEN "idle" ELSE state, queue, wakeQ)
    /\ UNCHANGED <<conv, file, used, proc, gone>>
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, swap, pending, waiter, batch, flCancel,
                   envStale, released, notice, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED ghost

\* turn_completed with engineInput: Claude ended work on a notice about
\* background work, and named no message of the office. A resumed process
\* sends it, with nothing done, when the last one ended with background work in
\* a cut turn; a turn of Claude's own that a send raced ends so too. The step
\* is free in time, up to the point where Claude takes the running turn's
\* input, which comes after that end. It ends no turn the office started, and
\* it leaves the unsaved record alone: the reconcile still asks. Before
\* ed291ac9 it did both. The engine goes on with the turn.
OwnInputEnd ==
    /\ ~OpenCode /\ Live /\ Told /\ ~gone /\ conv[proc] # {}
    /\ turn \in {"none", "owned"} /\ ~tsaved /\ ~tool
    /\ bgTurns < MaxBg /\ bgTurns' = bgTurns + 1
    /\ LET owned == state = "busy"
           ends == ~owned \/ Bug("ownInputEndsTurn")
           clears == /\ unsavedSid = proc
                     /\ \/ owned /\ Bug("ownInputEndsTurn")
                        \/ ~owned /\ Bug("ownInputClears")
       IN /\ IF ends
             THEN /\ state' = "idle" /\ failUsed' = FALSE
                  /\ pending' = FALSE /\ waiter' = FALSE /\ turnRec' = FALSE
                  /\ Request("idle", queue, wakeQ)
             ELSE UNCHANGED <<state, failUsed, pending, waiter, turnRec, fl,
                              rerun>>
          /\ IF clears THEN unsaved' = {} /\ unsavedSid' = NoSid
             ELSE UNCHANGED <<unsaved, unsavedSid>>
    /\ UNCHANGED <<queue, wakeQ, resumeId, turnRecWake, swap, batch, flCancel,
                   envStale, released, notice, cutWork, recoverDue>>
    /\ UNCHANGED engine
    /\ UNCHANGED <<crashes, cancels, forced, fails, memberActs, status, saves, dupWin, gapLost,
                   cutBy, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* clearTurnRecord, some time after a turn that left its record: a swap cut it,
\* or its send failed. The agent is saved first (QuietStore).
ClearRecord ==
    /\ Atomic /\ turnRec /\ state # "busy" /\ ~pending /\ swap = "none"
    /\ turn = "none" /\ fl \in {"none", "wait"}
    /\ turnRec' = FALSE
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRecWake,
                   state, swap, pending, waiter, fl, batch, rerun, flCancel,
                   envStale, released, notice, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED engine /\ UNCHANGED ghost

-----------------------------------------------------------------------------
(* Releases: the idle sweep (canDemote, demoteToLazy) and an environment *)
(* change (canReleaseForEnv, releaseForEnvNow). Both close the process   *)
(* and keep the session id.                                              *)

\* engineTurnHoldsRelease. Its 6 h cap on an open call is past only after
\* hours with no event; the state guard below already holds a busy turn.
EngineHolds == turn = "engine" /\ ~Bug("releaseEngineTurn")

Resumable == resumeId # NoSid /\ ~Drops(resumeId)

CanDemote ==
    /\ proc # NoSid /\ state = "idle" /\ ~pending /\ swap = "none" /\ fl = "none"
    /\ queue = {} /\ ~wakeQ /\ ~EngineHolds /\ Resumable

CanReleaseForEnv ==
    /\ proc # NoSid /\ state = "idle" /\ swap = "none" /\ ~EngineHolds /\ Resumable

Release(why) ==
    /\ Atomic
    /\ IF why = "idle" THEN CanDemote ELSE envStale /\ CanReleaseForEnv
    /\ badRelease' = (badRelease \/ turn # "none" \/ pending)
    /\ Cut("release")
    /\ proc' = NoSid /\ gone' = FALSE /\ KillTurn
    /\ released' = why
    /\ envStale' = FALSE
    \* a cancelled send can no longer end on the bound session
    /\ flCancel' = IF Cancelled THEN "swap" ELSE "no"
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, state, swap, pending, waiter, fl, batch, rerun,
                   failUsed, recoverDue>>
    /\ UNCHANGED <<conv, file, used>>
    /\ UNCHANGED <<crashes, cancels, forced, fails, memberActs, bgTurns, status, saves, dupWin,
                   gapLost, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

EnvChange ==
    /\ Atomic /\ ~envStale /\ proc # NoSid /\ memberActs < MaxMember
    /\ memberActs' = memberActs + 1
    /\ envStale' = TRUE
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, state, swap, pending, waiter, fl, batch, rerun,
                   flCancel, released, notice, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED engine
    /\ UNCHANGED <<crashes, cancels, forced, fails, bgTurns, status, saves, dupWin, gapLost,
                   cutBy, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

-----------------------------------------------------------------------------
(* Session replacement in place (replaceWith: a model, effort or access  *)
(* change, abort's slow path, both watchdog arms). The close bumps the   *)
(* cancel token, rejects the open deferred and ends the process; the     *)
(* install resumes the same session unless it is dropped. An access move *)
(* down first stops the turn in place; its end is held until the swap    *)
(* (abortForSwap), so the two are one step.                              *)

\* The cancel of a flush whose process a swap closes.
SwapCancel == IF fl \in {"prep", "send", "await"} THEN "swap" ELSE "no"

ReplaceStart(cause, kind) ==
    /\ Atomic /\ proc # NoSid /\ swap = "none"
    /\ swap' = kind
    /\ Cut(cause)
    /\ proc' = NoSid /\ gone' = FALSE /\ KillTurn
    /\ pending' = FALSE /\ waiter' = FALSE
    /\ flCancel' = SwapCancel
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, state, fl, batch, rerun, envStale, released,
                   failUsed, recoverDue>>
    /\ UNCHANGED <<conv, file, used>>
    /\ UNCHANGED <<crashes, cancels, fails, bgTurns, status, saves, dupWin,
                   gapLost, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* The install, the normalization of a busy agent whose turn died with no
\* deferred, and the post-swap flush kick (314ee9fb parts 3 and 4).
ReplaceEnd ==
    /\ Atomic /\ swap # "none"
    /\ LET s == resumeId
           drop == Drops(s)
           fresh == s = NoSid \/ drop
       IN /\ fresh => FreshSids # {}
          /\ LET n == IF fresh THEN CHOOSE x \in FreshSids : TRUE ELSE s
                 q2 == IF RequeueAt(s) THEN queue \cup unsaved ELSE queue
                 \* a settings edit takes the agent out of error and flushes
                 \* (editAgent); an access change keeps the error
                 st2 == IF state = "busy" /\ ~pending THEN "idle"
                        ELSE IF state = "error" /\ swap = "edit" THEN "idle"
                        ELSE state
             IN /\ proc' = n /\ resumeId' = IF fresh THEN NoSid ELSE s
                /\ used' = used \cup {n}
                /\ gone' = (~fresh /\ conv[s] = {})
                /\ file' = IF fresh THEN [file EXCEPT ![n] = "none"] ELSE file
                /\ queue' = q2 /\ wakeQ' = WakeAfter(drop)
                /\ IF RequeueAt(s)
                   THEN unsaved' = {} /\ unsavedSid' = NoSid
                   ELSE UNCHANGED <<unsaved, unsavedSid>>
                \* a drop that puts messages back in the queue of an errored
                \* agent schedules the failed-turn recovery
                \* (recoverRequeueInError)
                /\ reqErr' = reqErr \cup (IF RequeueAt(s) /\ st2 = "error"
                                          THEN unsaved ELSE {})
                /\ recoverDue' = (recoverDue \/ (RequeueAt(s) /\ st2 = "error"
                                                 /\ ~Bug("noRequeueRecovery")))
                /\ notice' = IF fresh THEN "none" ELSE notice
                /\ cutWork' = (~fresh /\ cutWork)
                /\ cutBy' = IF fresh THEN "none" ELSE cutBy
                /\ state' = st2
                /\ IF Bug("noPostSwapKick") THEN UNCHANGED <<fl, rerun>>
                   ELSE Request(st2, q2, wakeQ')
    /\ swap' = "none"
    /\ UNCHANGED <<turnRec, turnRecWake, pending, waiter, batch, flCancel,
                   envStale, released, failUsed>>
    /\ UNCHANGED <<conv, turn, tool, toolDone, stalled, tbatch, tsaved,
                   retried>>
    /\ UNCHANGED <<crashes, fails, memberActs, bgTurns, cancels, forced, status,
                   saves, dupWin, gapLost, badRelease, badTell, wrongBlame, nowCut,
                   sentCancelled>>

\* A member edits the model, effort or permissions ("edit": editAgent takes
\* an errored agent out of error and flushes), or changes the agent's
\* access ("keep": applyPrivileged and applyAccess keep the error).
Settings ==
  \E kind \in {"edit", "keep"} :
    /\ memberActs < MaxMember /\ ReplaceStart("settings", kind)
    /\ memberActs' = memberActs + 1 /\ UNCHANGED forced

\* sweepStuckFlushes, forced arm: a flush stuck past 60 s on an idle agent.
WatchForced ==
    /\ "forced" \in Watchdog
    /\ state = "idle" /\ queue # {} /\ fl \notin {"none", "accepted"} /\ swap = "none"
    /\ forced < MaxForced /\ ReplaceStart("settings", "keep")
    /\ forced' = forced + 1 /\ UNCHANGED memberActs

\* sweepStuckFlushes, busy arm: an owned turn quiet past 10 min with no
\* open tool call and messages waiting (aa39c87f). Never with an open call.
\* It acts only on a stalled turn, and stalls are bounded by MaxFail, so it
\* needs no bound of its own.
WatchBusy ==
    /\ "busy" \in Watchdog
    /\ turn = "owned" /\ pending /\ ~tool /\ state = "busy" /\ queue # {}
    /\ swap = "none" /\ stalled
    /\ ReplaceStart("settings", "keep")
    /\ UNCHANGED <<memberActs, forced>>

\* sweepStuckFlushes, idle arm: messages wait on an idle agent and no
\* flush runs.
WatchIdle ==
    /\ "idle" \in Watchdog /\ Atomic
    /\ state = "idle" /\ queue # {} /\ fl = "none" /\ swap = "none"
    /\ fl' = "wait" /\ rerun' = FALSE
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRec,
                   turnRecWake, state, swap, pending, waiter, batch, flCancel,
                   envStale, released, notice, cutWork, failUsed, recoverDue>>
    /\ UNCHANGED engine /\ UNCHANGED ghost

-----------------------------------------------------------------------------
(* Member cuts *)

\* abort: a Stop (stop), or the Stop part of a Send now or a move (~stop).
\* The deferred settles, a flush before its send is cancelled (the token),
\* and the agent idles. How the turn ends:
\*   "none"     no turn deferred is open: only the token and the state move;
\*   "inPlace"  the engine interrupts its turn and reports the end (Codex,
\*              OpenCode). That end clears nothing: Codex can end the turn
\*              before it writes the input, and never writes it then;
\*   "replace"  the process is closed and replaced (Claude always; a turn the
\*              engine runs on its own; a stalled or a gone one).
\* What the engine did not save by then (save) stays unsaved.
\* A Stop takes the stopped turn's own input out of the unsaved record (the
\* turn ended on purpose, removeStoppedSend). A Send now keeps it, and the
\* reconcile sends again what the engine did not save. Earlier sends stay.
AbortModes ==
    IF ~pending /\ turn # "engine" THEN {"none"}
    ELSE IF turn = "engine" \/ stalled \/ gone \/ ~Told THEN {"replace"}
    ELSE {"inPlace", "replace"}

Abort(stop) ==
  \E mode \in AbortModes,
     save \in IF turn = "owned" /\ ~tsaved /\ Told /\ ~gone
             THEN BOOLEAN ELSE {FALSE} :
    /\ Atomic /\ memberActs < MaxMember /\ swap = "none"
    /\ (turn # "none" \/ fl \in {"prep", "send"})
    /\ memberActs' = memberActs + 1
    /\ Cut("member")
    /\ IF save THEN SaveOf(proc, tbatch) ELSE UNCHANGED <<conv, file, saves>>
    /\ KillTurn
    /\ pending' = FALSE /\ waiter' = FALSE
    /\ IF mode = "replace"
       THEN proc' = NoSid /\ gone' = FALSE /\ swap' = "keep"
       ELSE UNCHANGED <<proc, gone, swap>>
    /\ flCancel' = IF fl \notin {"prep", "send", "await"} THEN "no"
                   ELSE IF mode = "replace" \/ flCancel = "swap" THEN "swap"
                   ELSE IF stop \/ flCancel = "stop" THEN "stop" ELSE "now"
    /\ state' = IF state = "error" THEN "error" ELSE "idle"
    \* updateState's move to idle requests a flush
    /\ IF state = "busy" THEN Request("idle", queue, wakeQ)
       ELSE UNCHANGED <<fl, rerun>>
    /\ LET ours == turn = "owned" /\ Ours
           drops == stop \/ Bug("sendNowDropsRecord")
           left == IF Bug("interruptClears") /\ mode = "inPlace"
                      /\ unsavedSid = proc THEN {}
                   ELSE IF ~(ours /\ drops) THEN unsaved
                   ELSE IF Bug("stopClearsAll") THEN {} ELSE unsaved \ tbatch
           unsavedNow == IF save THEN UnsavedOnly \ tbatch ELSE UnsavedOnly
           lost == unsavedNow \ left
       IN /\ unsaved' = left
          /\ unsavedSid' = IF left = {} THEN NoSid ELSE unsavedSid
          \* the stopped turn's own input, unless the engine saved it, ends
          \* by design. Any other loss has no excuse.
          /\ gapLost' = gapLost
               \cup {<<m, "stopEnds">> : m \in IF stop THEN lost \cap tbatch ELSE {}}
          /\ nowCut' = IF stop THEN nowCut ELSE nowCut \cup (unsavedNow \cap tbatch)
    /\ turnRec' = FALSE
    /\ UNCHANGED <<queue, wakeQ, resumeId, turnRecWake, batch,
                   envStale, released, failUsed, recoverDue>>
    /\ UNCHANGED used
    /\ UNCHANGED <<crashes, cancels, forced, fails, bgTurns, status, dupWin,
                   badRelease, badTell, wrongBlame, sentCancelled, reqErr>>

Stop == Abort(TRUE)
SendNow == Abort(FALSE)

\* A conversation change (engine switch, /clear, new conversation): the
\* session id is cleared, the process closed, the queue carried to the
\* fresh conversation and flushed during the drain. A message the old
\* process took and did not save ends with the old conversation, by design
\* (gap convChangeEnds).
ConvChange ==
  \E ok \in BOOLEAN :
    /\ UNCHANGED stopVars
    \* the change's own write of agents.json may fail
    /\ ~ok => (crashes < MaxCrash /\ lags < MaxLag /\ diskId # NoSid)
    /\ lags' = lags + (IF ok THEN 0 ELSE 1)
    /\ diskId' = IF ok THEN NoSid ELSE diskId
    /\ cutDisk' = (~ok /\ cutDisk) /\ UNCHANGED falseAlarm
    /\ ended' = ended \cup UnsavedOnly
    \* closeUnsavedConversation, stored before agents.json: a record with no
    \* name goes, a named one is no longer open
    /\ LET goes == unsavedSid = Nameless /\ ~Bug("changeKeepsNameless")
       IN /\ unsaved' = IF goes THEN {} ELSE unsaved
          /\ unsavedSid' = IF goes THEN NoSid ELSE unsavedSid
          /\ recOpen' = (recOpen /\ ~goes /\ Bug("changeKeepsOpen"))
    /\ nameLag' = FALSE /\ undone' = {}
    /\ Atomic /\ memberActs < MaxMember /\ swap = "none"
    /\ memberActs' = memberActs + 1
    /\ proc' = NoSid /\ gone' = FALSE /\ resumeId' = NoSid /\ KillTurn
    /\ pending' = FALSE /\ waiter' = FALSE
    /\ flCancel' = SwapCancel
    /\ state' = "idle" /\ recoverDue' = FALSE /\ failUsed' = FALSE
    /\ notice' = "none" /\ cutWork' = FALSE /\ cutBy' = "none"
    /\ released' = "none"
    /\ gapLost' = gapLost \cup {<<m, "convChangeEnds">> : m \in UnsavedOnly}
    /\ wakeQ' = WakeAfter(TRUE)
    /\ Request("idle", queue, wakeQ')
    /\ UNCHANGED <<queue, turnRec, turnRecWake,
                   swap, batch, envStale>>
    /\ UNCHANGED <<conv, file, used>>
    /\ UNCHANGED <<crashes, cancels, forced, fails, bgTurns, status, saves, dupWin,
                   badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

-----------------------------------------------------------------------------
(* Failed-turn recovery (recoverQueueAfterFailedTurn) *)

\* Once per failure streak: resumeIdOrDrop and a replaced process, then the
\* flush. A second failure in a row leaves the agent in error. A record whose
\* process never reported a session goes back in the queue (namelessUnsaved,
\* bb1adfc9): the conversation is still the agent's, as a change of it drops
\* such a record. A record of the conversation alone (claimUnsavedRecovery):
\* the session is resumed in a new process and the engine asked at once; what
\* it never saved is delivered, and when it saved everything the agent stays
\* in error and the streak's recovery is free again. One step: an arrival
\* during it waits (autoResumeInProgress).
Recover ==
    /\ Atomic /\ recoverDue /\ swap = "none"
    /\ recoverDue' = FALSE
    /\ LET s == resumeId
           nameless == s = NoSid /\ unsavedSid = Nameless /\ unsaved # {}
                       /\ ~Bug("noNamelessRecovery")
           queued == queue # {} \/ wakeQ \/ nameless
           record == UnsavedHere /\ ~Bug("noUnsavedRecovery")
           go == state = "error" /\ ~failUsed /\ (queued \/ record)
                 /\ ~Bug("noFailedTurnRecovery")
           back == unsaved \ conv[s]
       IN IF go /\ (queued \/ Drops(s))
          THEN /\ failUsed' = TRUE /\ state' = "idle"
               /\ proc' = NoSid /\ gone' = FALSE
               /\ wakeQ' = WakeAfter(Drops(s))
               /\ resumeId' = IF Drops(s) THEN NoSid ELSE s
               /\ IF RequeueAt(s)
                  THEN /\ queue' = queue \cup unsaved
                       /\ unsaved' = {} /\ unsavedSid' = NoSid
                  ELSE UNCHANGED <<queue, unsaved, unsavedSid>>
               /\ Request("idle", queue \cup (IF RequeueAt(s)
                                              THEN unsaved ELSE {}), wakeQ')
          ELSE IF go
          THEN /\ proc' = s /\ gone' = (conv[s] = {})
               /\ queue' = back /\ unsaved' = {} /\ unsavedSid' = NoSid
               /\ UNCHANGED <<resumeId, wakeQ>>
               /\ IF back # {}
                  THEN /\ failUsed' = TRUE /\ state' = "idle"
                       /\ Request("idle", back, wakeQ)
                  ELSE /\ failUsed' = FALSE
                       /\ UNCHANGED <<state, fl, rerun>>
          ELSE UNCHANGED <<failUsed, state, proc, gone, resumeId, queue, wakeQ,
                           unsaved, unsavedSid, fl, rerun>>
    /\ UNCHANGED <<turnRec, turnRecWake, swap, pending, waiter, batch,
                   flCancel, envStale, released, notice, cutWork>>
    /\ UNCHANGED <<conv, file, used, turn, tool, toolDone, stalled, tbatch,
                   tsaved, retried>>
    /\ UNCHANGED ghost

-----------------------------------------------------------------------------
(* A server restart *)

\* The server dies and boots. Memory is lost; the store, the agent record,
\* turns-in-flight.json and the engine's files stay. A turn in flight that
\* no restart wake started gets one wake. A batch the engine took before
\* onSendAccepted ran is still queued: it goes again (at-least-once).
Restart ==
    /\ crashes < MaxCrash
    /\ stopSent' = FALSE /\ UNCHANGED badStart
    /\ crashes' = crashes + 1
    /\ dupWin' = [m \in Msgs |-> dupWin[m] \/ (fl = "accepted" /\ m \in batch)]
    \* agent-restore.ts: a stored session that reads as empty is dropped at
    \* boot and its unsaved record goes back to the queue. planRestartWakes
    \* sends no wake to a conversation that is gone.
    /\ LET rec == IF nameLag THEN Nameless ELSE unsavedSid
           \* storedConversation: agents.json missed the session of an open
           \* record
           r == IF recOpen /\ rec \in Sids /\ ~Bug("bootIgnoresRecord")
                THEN rec ELSE diskId
           drop == Drops(r)
           fresh == r = NoSid \/ drop
           goes == /\ unsaved # {} /\ ~Bug("noRequeueUnsaved")
                   /\ \/ rec = Nameless /\ (fresh \/ Bug("bootSendsNameless"))
                      \/ drop /\ rec = r
           \* a record with no name takes the id of the resumed session, so
           \* the engine is asked about it
           sid == IF goes THEN NoSid ELSE IF rec = Nameless THEN r ELSE rec
           left == IF goes THEN {} ELSE unsaved
           q2 == queue \cup undone \cup (IF goes THEN unsaved ELSE {})
           cut == turn # "none" /\ tool
           \* noteCutAtStop: the boot knows only what is on disk. An engine's
           \* own turn has a record too (recordTurnStart)
           inFlight == turnRec \/ turn = "engine"
           warn == ~fresh /\ (inFlight \/ cutDisk)
           wake == turnRec /\ ~turnRecWake /\ r # NoSid /\ ~drop
           wq == WakeAfter(fresh) \/ wake
           asks == Tells /\ left # {} /\ ~drop /\ r # NoSid /\ sid = r
       IN /\ queue' = q2
          /\ lostWake' = (lostWake \/ (stopSent /\ ~turnRecWake /\ r # NoSid
                                      /\ ~drop /\ ~wake))
          /\ unsaved' = left /\ unsavedSid' = sid
          /\ resumeId' = IF drop THEN NoSid ELSE r
          \* restoreAgents ends with a write of agents.json
          /\ diskId' = IF crashes + 1 < MaxCrash /\ ~drop THEN r ELSE NoSid
          \* a change whose own write failed: its conversation is back
          /\ ended' = IF diskId # NoSid /\ diskId # resumeId THEN {} ELSE ended
          /\ cutBy' = IF cut THEN "boot" ELSE cutBy
          \* a Stop's cut is in the engine's history: no boot warns of it
          /\ notice' = IF warn THEN "boot"
                       ELSE IF cutBy = "member" THEN "member" ELSE "none"
          /\ cutWork' = warn
          /\ cutDisk' = (crashes + 1 < MaxCrash /\ warn)
          \* not after a change whose write failed: its conversation is back,
          \* and so is what it was not told
          /\ falseAlarm' = (falseAlarm \/ (warn /\ ~inFlight /\ diskId = resumeId
                                          /\ cutBy \in {"none", "member"}))
          /\ wakeQ' = wq
          /\ fl' = IF q2 # {} \/ wq \/ asks THEN "wait" ELSE "none"
    /\ nameLag' = FALSE /\ undone' = {} /\ recOpen' = (recOpen /\ unsaved' # {}) /\ UNCHANGED lags
    /\ turnRec' = FALSE /\ turnRecWake' = FALSE
    /\ state' = "idle" /\ proc' = NoSid /\ gone' = FALSE /\ swap' = "none"
    /\ KillTurn
    /\ pending' = FALSE /\ waiter' = FALSE
    /\ batch' = {} /\ rerun' = FALSE /\ flCancel' = "no"
    /\ envStale' = FALSE /\ released' = "boot"
    /\ failUsed' = FALSE /\ recoverDue' = FALSE
    /\ UNCHANGED <<conv, file, used>>
    /\ UNCHANGED <<fails, memberActs, bgTurns, cancels, forced, status, saves,
                   gapLost, badRelease, badTell, wrongBlame, nowCut, sentCancelled, reqErr>>

\* The server's stop: the service manager signals the server and its engines
\* together. The engine dies in an awaited turn before the office handles its
\* own signal, so the death reads as a failure and its timers start. They
\* decide only after the office handled a signal that arrived
\* (afterStopShows), so the turn's record stays and no recovery runs. Before
\* dbf4e5b7 they waited 1 s, and a blocked event loop ran them first.
StopKill ==
    /\ Atomic /\ Live /\ turn = "owned" /\ ~gone /\ pending /\ fl = "await"
    /\ swap = "none" /\ crashes < MaxCrash
    /\ stopSent' = TRUE /\ UNCHANGED <<lostWake, badStart>>
    /\ proc' = NoSid /\ gone' = FALSE
    /\ KillTurn
    /\ Cut("died")
    /\ pending' = FALSE /\ waiter' = FALSE
    /\ state' = "error" /\ recoverDue' = TRUE
    /\ turnRec' = (turnRec /\ ~Bug("stopUnseen"))
    /\ UNCHANGED <<queue, wakeQ, unsaved, unsavedSid, resumeId, turnRecWake,
                   swap, fl, batch, rerun, flCancel, envStale, released, failUsed>>
    /\ UNCHANGED <<conv, file, used>>
    /\ UNCHANGED <<crashes, fails, cancels, forced, memberActs, bgTurns, status, saves,
                   dupWin, gapLost, badRelease, badTell, wrongBlame, nowCut,
                   sentCancelled, reqErr>>
    /\ QuietStore

\* The recovery's timer ran before the office handled the signal.
StopRecover ==
    /\ Bug("stopUnseen") /\ stopSent /\ Recover /\ QuietStore
    /\ badStart' = (badStart \/ state' # state \/ proc' # proc)
    /\ UNCHANGED <<stopSent, lostWake>>

-----------------------------------------------------------------------------
OfficeStep ==
    \/ FlushWait \/ FlushSend \/ SendLost \/ SendRefused \/ SendLate \/ OfficeDrain \/ FlushAwait
    \/ Attach \/ ClearRecord
    \/ Release("idle") \/ Release("env") \/ ReplaceEnd \/ Recover
    \/ WatchForced \/ WatchBusy \/ WatchIdle

EngineStep ==
    \/ EngineAccept \/ EngineAcceptLate \/ SendThrow \/ ToolStart \/ ToolEnd \/ EngineSave
    \/ EngineMakeFile \/ TurnComplete \/ TurnError \/ GoneFail \/ GoneEnds \/ StreamEnds
    \/ Stall \/ ServerLost \/ EngineOwnTurn \/ EngineOwnEnd
    \/ OwnInputEnd

OutsideStep ==
    \/ \E m \in Msgs : Arrive(m) \/ Cancel(m)
    \/ EarlyStart \/ IdleDies
    \/ Settings \/ Stop \/ SendNow \/ EnvChange

Next ==
    \/ /\ ~stopSent
       /\ \/ (OfficeStep \/ EngineStep \/ OutsideStep) /\ Quiet
          \/ Report \/ ConvChange \/ StopKill
          \/ \E m \in Msgs : CancelUnsaved(m)
    \/ Restart \/ StopRecover

\* Fairness: the office's own steps, the engine's normal progress, and the
\* engine's answer to a gone session. No fairness on arrivals, member
\* steps, restarts, failures, stalls, deaths, tool starts or the engine's
\* own turns.
Fairness ==
    /\ WF_vars(FlushWait /\ Quiet) /\ WF_vars(FlushSend /\ Quiet) /\ WF_vars(SendLost /\ Quiet)
    /\ WF_vars(SendRefused /\ Quiet)
    /\ WF_vars(OfficeDrain /\ Quiet)
    /\ WF_vars(FlushAwait /\ Quiet) /\ WF_vars(ReplaceEnd /\ Quiet) /\ WF_vars(Recover /\ Quiet)
    /\ WF_vars(WatchForced /\ Quiet) /\ WF_vars(WatchBusy /\ Quiet) /\ WF_vars(WatchIdle /\ Quiet)
    /\ WF_vars(EngineAccept /\ Quiet) /\ WF_vars(EngineSave /\ Quiet) /\ WF_vars(ToolEnd /\ Quiet)
    /\ WF_vars(TurnComplete /\ Quiet)
    /\ WF_vars(GoneFail /\ Quiet) /\ WF_vars(EngineOwnEnd /\ Quiet)
    /\ WF_vars(Report)
    /\ WF_vars(stopSent /\ Restart)

Spec == Init /\ [][Next]_vars
LiveSpec == Spec /\ Fairness

-----------------------------------------------------------------------------
(* Properties (README "What it proves") *)

TypeOK ==
    /\ undone \subseteq Msgs
    /\ queue \subseteq Msgs /\ unsaved \subseteq Msgs /\ batch \subseteq Msgs
    /\ swap \in {"none", "edit", "keep"}
    /\ flCancel \in {"no", "stop", "now", "swap"}
    /\ state \in {"idle", "busy", "error"}
    /\ turn \in {"none", "owned", "engine"}
    /\ fl \in {"none", "wait", "prep", "send", "accepted", "await"}
    /\ proc \in Sids \cup {NoSid} /\ resumeId \in Sids \cup {NoSid}
    /\ unsavedSid \in Sids \cup {NoSid, Nameless}
    /\ diskId \in Sids \cup {NoSid}
    /\ (nameLag \/ recOpen => unsaved # {})
    \* only a send in flight outlives the process of a gone session
    /\ (gone /\ proc = NoSid) => fl = "send"

\* Every message the office accepted is still somewhere it can reach the
\* agent from, or the agent has it, or its sender took it back.
NoLoss ==
    \A m \in Acked :
        \/ m \in queue \/ m \in unsaved \/ SavedAnywhere(m)
        \/ ExcusedLoss(m)

\* No message is saved twice across the agent's conversations, except
\* after a restart in the accept window (at-least-once, by design).
NoDuplicate ==
    \A m \in Msgs :
        \/ saves[m] <= 1
        \/ dupWin[m] /\ Gap("atLeastOnce")

\* A message that a member threw away with its conversation does not come
\* back, unless the change itself never reached the disk.
ClearedStaysCleared == ended \cap queue = {}

\* A release never closes a process that runs a turn or owes a turn end.
ReleaseOnlyWhenQuiet == ~badRelease

\* A turn after a cut tool call says so, and never blames a member for a
\* cut no member made.
CutTold == ~badTell
NoFalseBlame == ~wrongBlame
\* A boot warns of a cut only when a turn was in flight, or a cut that no Stop
\* made is still untold.
NoFalseAlarm == ~falseAlarm

\* A turn that the server's stop cut gets its wake at the boot, unless a wake
\* started it or its conversation is gone. A stopping server starts nothing.
StopCutWoken == ~lostWake
\* A queued wake waits in the conversation of the turn it continues, never in
\* a fresh one.
WakeHasConversation == wakeQ => resumeId # NoSid
StopStartsNothing == ~badStart

\* An ask answer is never dropped: a cancel reopens the ask.
AskNeverOrphaned == \A m \in AskMsgs : status[m] # "cancelled"

\* A message its sender took back does not reach the engine.
CancelHonest == sentCancelled = {}

\* No missed trigger: messages never wait on an idle agent with no flush
\* running, which is the guard of the watchdog's idle arm. The arm stays a
\* backstop for bugs the model does not have.
NoIdleStall == ~(state = "idle" /\ queue # {} /\ fl = "none" /\ swap = "none")

Safety ==
    /\ TypeOK /\ NoLoss /\ NoDuplicate /\ ReleaseOnlyWhenQuiet /\ CutTold
    /\ NoFalseBlame /\ AskNeverOrphaned /\ CancelHonest /\ NoIdleStall
    /\ ClearedStaysCleared /\ StopCutWoken /\ StopStartsNothing
    /\ WakeHasConversation /\ NoFalseAlarm

\* The cannotTell gap, as liveness: an engine that cannot tell what it
\* saved leaves the record to the next turn end, and nothing wakes for it.
\* A shape excuse on purpose: this shape is the gap's own definition.
Unanswered(m) ==
    /\ m \in unsaved /\ m \notin tbatch /\ queue = {} /\ ~wakeQ
    /\ Gap("cannotTell") /\ ~Tells

\* Every accepted message is saved by the engine in the end, or taken back
\* by its sender, or lost or left on a path KnownGaps names.
EveryQueuedGetsTurn ==
    \A m \in Msgs :
        (status[m] = "acked") ~>
            (SavedAnywhere(m) \/ status[m] # "acked" \/ ExcusedLoss(m)
             \/ Unanswered(m))

-----------------------------------------------------------------------------
(* Witnesses (README "Witnesses"). Each is a step that must be reachable: *)
(* check.sh checks it as a property that TLC must find violated.          *)

\* Invariants: a state that must be reachable.
W_IdleRelease == released # "idle"
\* A released session starts with no flush (EarlyStart).
W_EarlyStart == [][~(released \in {"idle", "env", "boot"} /\ released' = "none"
                       /\ fl = "none" /\ fl' = "none" /\ proc' # NoSid)]_vars
W_StopKill == ~(stopSent /\ turnRec /\ ~turnRecWake /\ unsaved # {})
W_EnvRelease == released # "env"
W_PreSendCancel == ~(swap # "none" /\ fl = "prep" /\ Cancelled)
W_EngineTurnHoldsQueue == ~(turn = "engine" /\ queue # {} /\ fl = "none")
W_AtLeastOnce == \A m \in Msgs : ~(saves[m] >= 2 /\ dupWin[m])
W_ServerRetry == ~(retried /\ tsaved)

\* Action properties: a step that must be taken.
W_RestartWake == [][~(wakeQ /\ fl = "accepted" /\ fl' = "await")]_vars
W_Requeue == [][~(unsaved # {} /\ unsaved' = {} /\ unsaved \subseteq queue'
                  /\ ~(unsaved \subseteq queue))]_vars
\* A member step (ConvChange) drops a gone session's id too: not these.
W_GoneRecovered == [][~(gone /\ turn = "owned" /\ ~gone' /\ resumeId' = NoSid
                        /\ memberActs' = memberActs)]_vars
\* The send's refusal recovers a gone session whose process ended first.
W_GoneRefused == [][~(gone /\ proc = NoSid /\ fl = "send" /\ ~gone'
                      /\ resumeId' = NoSid /\ memberActs' = memberActs
                      /\ crashes' = crashes)]_vars
\* A send resolves after its process died, and its batch is in the record.
W_LateDied == [][~(fl = "send" /\ proc = NoSid /\ ~gone /\ batch # {}
                   /\ fl' # "send" /\ batch \subseteq unsaved')]_vars
W_DropEmpty == [][~(resumeId # NoSid /\ file[resumeId] = "empty"
                    /\ resumeId' # resumeId /\ proc' # NoSid)]_vars
W_Normalized == [][~(swap # "none" /\ swap' = "none" /\ state = "busy" /\ state' = "idle")]_vars
W_CleanEnd == [][~(pending /\ proc # NoSid /\ proc' = NoSid /\ ~pending'
                   /\ swap' = "none" /\ fails' > fails)]_vars
\* A process that dies in an awaited turn fails that turn.
W_DiedInTurn == [][~(pending /\ fl = "await" /\ proc # NoSid /\ proc' = NoSid
                     /\ fails' > fails /\ state' = "error")]_vars
\* The end of the engine's own input comes in an owned turn that the engine
\* did not save yet, and on an idle agent whose record waits for the reconcile.
W_OwnInputInTurn == [][~(bgTurns' > bgTurns /\ pending /\ fl = "await"
                         /\ unsaved # {})]_vars
W_OwnInputAtRecord == [][~(bgTurns' > bgTurns /\ turn' = "none"
                           /\ state = "idle" /\ UnsavedOnly # {})]_vars
W_BusyArm == [][~(stalled /\ swap' # "none")]_vars
W_ForcedArm == [][~(forced' > forced)]_vars
W_FailRecovered == [][~(state = "error" /\ failUsed' /\ ~failUsed)]_vars
\* A reconcile sends a record the engine never saved again; a recovery
\* of a record alone delivers it.
W_Reconcile == [][~(unsaved # {} /\ unsaved' = {} /\ fl = "wait"
                    /\ resumeId # NoSid /\ resumeId' = resumeId
                    /\ queue' # queue)]_vars
\* The engine saves a message that a Send now cut before the save.
W_SendNowResent == \A m \in nowCut : ~SavedAnywhere(m)
\* The same process is asked after a Send now stopped its turn in place, and
\* the message goes back in the queue: a replaced process that resumed a
\* conversation with nothing in it would be gone.
W_InPlaceResent == [][~(fl = "wait" /\ proc # NoSid /\ proc' = proc /\ ~gone
                        /\ conv[proc] = {} /\ nowCut \cap (queue' \ queue) # {})]_vars
\* session.send resolves after a Stop or a Send now cut its turn.
W_LateStop == [][~(fl = "accepted" /\ fl' = "await" /\ flCancel = "stop")]_vars
W_LateNow == [][~(fl = "accepted" /\ fl' = "await" /\ flCancel = "now"
                  /\ unsaved' # {})]_vars
\* Only Recover sets failUsed, so an arrival or a settings edit is not the
\* step.
W_UnsavedRecovered == [][~(state = "error" /\ queue = {} /\ unsaved # {}
                           /\ unsavedSid # Nameless /\ ~failUsed /\ failUsed'
                           /\ state' = "idle" /\ queue' # {})]_vars
\* The same for a record whose process never reported a session.
W_NamelessRecovered == [][~(state = "error" /\ queue = {} /\ ~wakeQ
                            /\ unsavedSid = Nameless /\ ~failUsed /\ failUsed'
                            /\ state' = "idle" /\ queue' # {})]_vars
\* A cancel that cannot be saved is refused.
W_CancelRefused == [][~(cancels' > cancels /\ lags' > lags /\ queue' = queue)]_vars
\* A boot resumes the session of an open record that agents.json missed.
W_BootFromRecord == [][~(crashes' > crashes /\ recOpen /\ unsavedSid \in Sids
                         /\ diskId # unsavedSid /\ resumeId' = unsavedSid)]_vars
\* A boot gives a record with no name the session it resumes.
W_BootNames == [][~(crashes' > crashes /\ nameLag /\ unsaved' # {}
                    /\ unsavedSid' = resumeId' /\ resumeId' # NoSid)]_vars
\* A change ends a conversation whose process did not report its id yet.
W_ChangeBeforeReport == [][~(memberActs' > memberActs /\ unsavedSid = Nameless
                             /\ unsaved # {} /\ unsaved' = {} /\ queue' = queue
                             /\ fl' # "accepted" /\ ended' # ended)]_vars
\* A boot warns from agents.json alone: the turn's record is gone.
W_BootFromCut == [][~(crashes' > crashes /\ cutDisk /\ ~turnRec /\ turn = "none"
                      /\ notice' = "boot")]_vars
\* A send that the engine did not take gives the fact back.
W_CutGivenBack == [][~(fl = "send" /\ ~cutWork /\ cutWork')]_vars
\* A boot after a Stop's cut does not warn.
W_StopNotWarned == [][~(crashes' > crashes /\ cutBy = "member"
                        /\ notice' = "member")]_vars
W_CutTold == [][~(notice # "none" /\ fl = "send" /\ fl' = "accepted")]_vars
\* The batch guard is not too wide: a message queued after the snapshot is
\* taken back while the flush sends.
W_CancelOutsideBatch == [][~(fl \in {"prep", "send"} /\ cancels' > cancels
                              /\ \E m \in queue \ batch : m \notin queue')]_vars

=============================================================================
