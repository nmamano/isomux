------------------------------ MODULE Messages ------------------------------
(***************************************************************************)
(* Scheduled messages (server/scheduled-messages.ts) and the resume after *)
(* a usage limit (server/handoff-and-wake.ts): the two timed sends the     *)
(* server makes to an agent, each kept on disk across restarts. See        *)
(* formal/schedules/README.md.                                             *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

\* BEGIN CONFORMANCE
\* Each name is a fact of today's code that a test pins
\* (formal/schedules/conformance.test.ts). A fact that names a gap turns
\* red when the gap is fixed: then take the gap out of KnownGaps.
\*
\* The tick hands an entry to the receiver's queue, then saves the entry
\* list without it (scheduled-messages.ts tick): "enqueueThenRemove".
FIRE_ORDER == "enqueueThenRemove"
\* The queue item of a scheduled message carries no dedupe key, so the
\* queue takes a second copy of the same entry (gap refireAfterCrash).
FIRE_DEDUPE_KEY == "none"
\* The enqueue results of a scheduled message: what the tick does on each.
\* 403: the receiver does not fit the sender's pack; 404: no receiver;
\* 409: the receiver is stopped; 429: its queue is full.
\* 500: the queue could not save the item (also every enqueue after the
\* queue stopped saving, at shutdown). A usage cap refusal is a 429.
DROP_STATUSES == {403, 404}
RETRY_STATUSES == {409, 429, 500}
\* The pack fit rule gives a sender with no live token no pack
\* (message-queue.ts agentSendDoesNotFit; gap killedSenderUnfit).
KILLED_SENDER_PACK == "none"
\* A due resume after a usage limit is cleared on disk before its send
\* (handoff-and-wake.ts fireLimitResume): "dropThenSend".
RESUME_ORDER == "dropThenSend"
\* END CONFORMANCE

CONSTANTS
    Bugs,          \* defects put back (README "Mutants")
    KnownGaps,     \* gaps the board tracks; a property excuses only these
    Limits,        \* faults a model turns on: "crash" (a restart at any
                   \* step), "saveFail" (a save that throws or is caught)
    Families,      \* office changes a model runs (README "Models")
    Quota,         \* MAX_PENDING_PER_SENDER, scaled down
    Deadline,      \* DELIVERY_DEADLINE_MS, in clock steps
    Horizon,       \* how far ahead a deliverAt may be, in clock steps
    MaxTime,       \* the last clock value
    MaxSteps,      \* office changes per behaviour
    MaxRestarts,   \* restarts per behaviour
    MaxArms        \* usage-limit stops of the agent per behaviour

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps
Limit(l) == l \in Limits
Fam(f) == f \in Families

ASSUME FIRE_ORDER = "enqueueThenRemove" /\ RESUME_ORDER = "dropThenSend"
ASSUME Quota >= 1 /\ Deadline >= 1 /\ Horizon >= 1

\* ---------------------------------------------------------------------------
\* Agent s (the sender, managed by a member who may have a permission pack)
\* schedules messages to agent r. Entry ids are e1 and e2. Agent r also has
\* the resume after a usage limit. Time 0 is "no entry".
Entries == {"e1", "e2"}
None == 0
Times == 1..(MaxTime + Horizon)
Arms == 1..MaxArms
RecvStates == {"live", "stopped", "full", "gone"}

VARIABLES
    now,         \* the clock, 1..MaxTime
    up,          \* the server runs
    disk,        \* entry -> deliverAt in scheduled-messages.json, or None
    mem,         \* entry -> deliverAt in the manager's list, or None
    made,        \* entry -> "no" | "ok" | "refused" | "quota": the schedule
                 \* answer ("quota": refused for the quota)
    created,     \* entry -> the order of its creation (sort tiebreak)
    ticking,     \* a tick runs (synchronous: only it or a crash steps)
    tried,       \* entries the running tick has handled
    blocked,     \* a retryable failure blocked r for the rest of the tick
    firing,      \* entry whose enqueue is done and whose removal is not
    sent,        \* entry -> copies handed to r's queue
    cancelled,   \* entry -> a cancel answered ok
    afterCancel, \* entry -> a copy was handed over after an ok cancel
    dropped,     \* entry -> "no" | "fit" | "gone" | "deadline"
    unfit,       \* a copy reached r outside the pack of s, s live
    unfitKilled, \* the same, s killed
    leapt,       \* a copy reached r while an earlier due entry waited
    recv,        \* r: "live" | "stopped" | "full" | "gone"
    fits,        \* r fits inside s's pack
    packed,      \* s's member has a permission pack
    senderLive,  \* s is not killed
    switchOn,    \* the office switch of the resume after a usage limit
    resDisk,     \* r's limitResumeAt in agents.json: <<arm, due>> or <<0, 0>>
    resMem,      \* the same in memory (the timer waits for it)
    resFiring,   \* arm whose resume was cleared and not yet sent, or 0
    arm,         \* usage-limit stops of r so far
    resSent,     \* arm -> resumes sent for it
    resDropped,  \* arm -> its resume was dropped by work, a kill or the switch
    resLate,     \* a resume was sent for an arm dropped before
    steps,       \* office changes so far
    restarts

vars == <<now, up, disk, mem, made, created, ticking, tried, blocked, firing,
          sent, cancelled, afterCancel, dropped, unfit, unfitKilled, leapt, recv, fits, packed,
          senderLive, switchOn, resDisk, resMem, resFiring, arm, resSent,
          resDropped, resLate, steps, restarts>>

NoRes == <<0, 0>>

TypeOK ==
  /\ now \in 1..MaxTime
  /\ up \in BOOLEAN
  /\ disk \in [Entries -> {None} \cup Times]
  /\ mem \in [Entries -> {None} \cup Times]
  /\ made \in [Entries -> {"no", "ok", "refused", "quota"}]
  /\ ticking \in BOOLEAN
  /\ tried \subseteq Entries
  /\ firing \in Entries \cup {"none"}
  /\ sent \in [Entries -> 0..3]
  /\ dropped \in [Entries -> {"no", "fit", "gone", "deadline"}]
  /\ recv \in RecvStates
  /\ resFiring \in 0..MaxArms
  /\ arm \in 0..MaxArms
  /\ resSent \in [Arms -> 0..3]

Init ==
  /\ now = 1
  /\ up = TRUE
  /\ disk = [e \in Entries |-> None]
  /\ mem = [e \in Entries |-> None]
  /\ made = [e \in Entries |-> "no"]
  /\ created = [e \in Entries |-> 0]
  /\ ticking = FALSE
  /\ tried = {}
  /\ blocked = FALSE
  /\ firing = "none"
  /\ sent = [e \in Entries |-> 0]
  /\ cancelled = [e \in Entries |-> FALSE]
  /\ afterCancel = [e \in Entries |-> FALSE]
  /\ dropped = [e \in Entries |-> "no"]
  /\ unfit = FALSE
  /\ unfitKilled = FALSE
  /\ leapt = FALSE
  /\ recv = "live"
  /\ fits \in BOOLEAN
  /\ packed \in BOOLEAN
  /\ senderLive = TRUE
  /\ switchOn = TRUE
  /\ resDisk = NoRes
  /\ resMem = NoRes
  /\ resFiring = 0
  /\ arm = 0
  /\ resSent = [a \in Arms |-> 0]
  /\ resDropped = [a \in Arms |-> FALSE]
  /\ resLate = FALSE
  /\ steps = 0
  /\ restarts = 0

\* A request or an office change may step only between ticks: the tick is
\* synchronous code, so only a crash cuts into it.
Idle == up /\ ~ticking /\ firing = "none" /\ resFiring = 0

Pending(e) == mem[e] # None
Due(e) == Pending(e) /\ mem[e] <= now
\* tick's sort: deliverAt, then createdAt.
Before(f, e) ==
  \/ mem[f] < mem[e]
  \/ mem[f] = mem[e] /\ created[f] < created[e]

resKeep == <<switchOn, resDisk, resMem, resFiring, arm, resSent, resDropped,
             resLate>>
office == <<recv, fits, packed, senderLive>>

\* ---------------------------------------------------------------------------
\* schedule(): text and deliverAt checked by the route; the receiver exists;
\* the quota counts every entry of the sender in the list (past due ones
\* too); then one save. A save that throws takes the entry back out (500).
Schedule(e) ==
  /\ Idle
  /\ made[e] = "no"
  /\ senderLive
  /\ \E at \in (now + 1)..(now + Horizon) :
       IF recv = "gone"
       THEN /\ made' = [made EXCEPT ![e] = "refused"]
            /\ UNCHANGED <<disk, mem, created>>
       ELSE IF Cardinality({f \in Entries : Pending(f)}) >= Quota
           + (IF Bug("quotaOnlyFuture")
                THEN Cardinality({f \in Entries : Due(f)}) ELSE 0)
       THEN /\ made' = [made EXCEPT ![e] = "quota"]
            /\ UNCHANGED <<disk, mem, created>>
       ELSE \/ /\ mem' = [mem EXCEPT ![e] = at]
               /\ disk' = [f \in Entries |-> IF f = e THEN at ELSE mem[f]]
               /\ made' = [made EXCEPT ![e] = "ok"]
               /\ created' = [created EXCEPT
                    ![e] = 1 + Cardinality({f \in Entries : made[f] = "ok"})]
            \/ /\ Limit("saveFail")
               /\ made' = [made EXCEPT ![e] = "refused"]
               /\ UNCHANGED <<disk, mem, created>>
  /\ UNCHANGED <<now, up, ticking, tried, blocked, firing, sent, cancelled,
                 afterCancel, dropped, unfit, unfitKilled, leapt, steps, restarts>>
  /\ UNCHANGED office /\ UNCHANGED resKeep

\* cancel(): the sender's own pending entry; a 404 otherwise (fired, unknown
\* or another sender's). A save that throws puts it back (500).
Cancel(e) ==
  /\ Idle
  /\ Pending(e)
  /\ ~cancelled[e]
  /\ \/ /\ mem' = [mem EXCEPT ![e] = None]
        /\ disk' = IF Bug("cancelNotSaved") THEN disk
                   ELSE [f \in Entries |-> IF f = e THEN None ELSE mem[f]]
        /\ cancelled' = [cancelled EXCEPT ![e] = TRUE]
     \/ /\ Limit("saveFail")
        /\ UNCHANGED <<mem, disk, cancelled>>
  /\ UNCHANGED <<now, up, made, created, ticking, tried, blocked, firing,
                 sent, afterCancel, dropped, unfit, unfitKilled, leapt, steps, restarts>>
  /\ UNCHANGED office /\ UNCHANGED resKeep

\* ---------------------------------------------------------------------------
\* tick(): the due entries in order. Each is one step; between two of them
\* nothing else runs.
TickStart ==
  /\ Idle
  /\ \E e \in Entries : Due(e)
  /\ ticking' = TRUE
  /\ tried' = {}
  /\ blocked' = FALSE
  /\ UNCHANGED <<now, up, disk, mem, made, created, firing, sent, cancelled,
                 afterCancel, dropped, unfit, unfitKilled, leapt, steps, restarts>>
  /\ UNCHANGED office /\ UNCHANGED resKeep

TickEnd ==
  /\ up /\ ticking /\ firing = "none"
  /\ \A e \in Entries : Due(e) => e \in tried
  /\ ticking' = FALSE
  /\ UNCHANGED <<now, up, disk, mem, made, created, tried, blocked, firing,
                 sent, cancelled, afterCancel, dropped, unfit, unfitKilled, leapt, steps,
                 restarts>>
  /\ UNCHANGED office /\ UNCHANGED resKeep

\* The removal of an entry: memory, then a best-effort save (a save that
\* throws leaves the entry on disk; a restart loads it again).
RemoveSaved(e) ==
  /\ mem' = [mem EXCEPT ![e] = None]
  /\ \/ disk' = [f \in Entries |-> IF f = e THEN None ELSE mem[f]]
     \/ Limit("saveFail") /\ UNCHANGED disk

\* enqueueMessage's refusals for an agent sender, in its order: no
\* receiver (404), stopped (409), queue full (429), the pack fit (403).
FitsNow ==
  \/ ~packed
  \/ fits
  \/ ~senderLive /\ KILLED_SENDER_PACK = "none"
EnqueueResult ==
  IF recv = "gone" THEN 404
  ELSE IF recv = "stopped" THEN 409
  ELSE IF recv = "full" THEN 429
  ELSE IF ~FitsNow /\ ~Bug("noFitCheck") THEN 403
  ELSE 200

\* A save of the queue may fail: the item is taken back, and the send
\* answers 500.
Results ==
  {EnqueueResult}
    \cup (IF Limit("saveFail") /\ EnqueueResult = 200 THEN {500} ELSE {})

TickEntry(e) ==
  /\ up /\ ticking /\ firing = "none"
  /\ Due(e) /\ e \notin tried
  /\ \A f \in Entries : (Due(f) /\ f \notin tried) => ~Before(f, e)
  /\ tried' = tried \cup {e}
  /\ IF blocked
     THEN UNCHANGED <<mem, disk, sent, afterCancel, unfit, unfitKilled, leapt,
                      firing, dropped, blocked>>
     ELSE \E res \in Results :
       IF res = 200
       THEN \* Handed over. The removal follows in the same synchronous
            \* block (FireRemove); only a crash comes between.
            /\ sent' = [sent EXCEPT ![e] = @ + 1]
            /\ afterCancel' = [afterCancel EXCEPT ![e] = @ \/ cancelled[e]]
            /\ unfit' = (unfit \/ (packed /\ ~fits /\ senderLive))
            /\ unfitKilled' = (unfitKilled \/ (packed /\ ~fits /\ ~senderLive))
            /\ leapt' = (leapt \/ \E f \in Entries \ {e} : Due(f) /\ Before(f, e))
            /\ IF Bug("removeThenEnqueue")
               THEN \* Saved before the enqueue: no window after it.
                    /\ mem' = [mem EXCEPT ![e] = None]
                    /\ disk' = [f \in Entries |-> IF f = e THEN None ELSE mem[f]]
                    /\ firing' = "none"
               ELSE /\ firing' = e
                    /\ UNCHANGED <<mem, disk>>
            /\ UNCHANGED <<dropped, blocked>>
       ELSE IF res = 500 /\ Bug("dropOn500")
       THEN \* The mutant: a failed save drops the entry, with no notice.
            /\ RemoveSaved(e)
            /\ UNCHANGED <<sent, afterCancel, unfit, unfitKilled, leapt, firing,
                           blocked, dropped>>
       ELSE IF res \in DROP_STATUSES
            \/ now - mem[e] > Deadline
       THEN \* Dropped, with a notice to the sender.
            /\ RemoveSaved(e)
            /\ dropped' = [dropped EXCEPT ![e] =
                 IF res = 403 THEN "fit" ELSE IF res = 404 THEN "gone"
                 ELSE "deadline"]
            /\ UNCHANGED <<sent, afterCancel, unfit, unfitKilled, leapt, firing,
                           blocked>>
       ELSE \* 409, 429 or 500: stays pending; later entries for r wait.
            /\ blocked' = ~Bug("leapfrog")
            /\ UNCHANGED <<mem, disk, sent, afterCancel, unfit, unfitKilled,
                           leapt, firing, dropped>>
  /\ UNCHANGED <<now, up, made, created, ticking, cancelled, steps,
                 restarts>>
  /\ UNCHANGED office /\ UNCHANGED resKeep

\* removeAndPersistBestEffort after the enqueue. The mutant
\* removeThenEnqueue saves the removal before the enqueue instead: a crash
\* between loses the entry (modelled in RemoveFirst).
FireRemove ==
  /\ up /\ firing # "none"
  /\ RemoveSaved(firing)
  /\ firing' = "none"
  /\ UNCHANGED <<now, up, made, created, ticking, tried, blocked, sent,
                 cancelled, afterCancel, dropped, unfit, unfitKilled, leapt, steps, restarts>>
  /\ UNCHANGED office /\ UNCHANGED resKeep

\* The mutant's own order: the removal is saved, a crash may come, then the
\* enqueue.
RemoveFirst(e) ==
  /\ Bug("removeThenEnqueue")
  /\ up /\ ticking /\ firing = "none"
  /\ Due(e) /\ e \notin tried /\ ~blocked
  /\ \A f \in Entries : (Due(f) /\ f \notin tried) => ~Before(f, e)
  /\ EnqueueResult = 200
  /\ mem' = [mem EXCEPT ![e] = None]
  /\ disk' = [f \in Entries |-> IF f = e THEN None ELSE mem[f]]
  /\ up' = FALSE
  /\ ticking' = FALSE
  /\ restarts < MaxRestarts
  /\ restarts' = restarts + 1
  /\ UNCHANGED <<now, made, created, tried, blocked, firing, sent, cancelled,
                 afterCancel, dropped, unfit, unfitKilled, leapt, steps>>
  /\ UNCHANGED office /\ UNCHANGED resKeep

\* ---------------------------------------------------------------------------
\* The resume after a usage limit, of agent r.
\* armLimitResume: a turn a usage limit stopped, with a reset in the future.
ArmResume ==
  /\ Idle
  /\ Fam("resume")
  /\ arm < MaxArms
  /\ recv \in {"live", "full"}
  /\ switchOn
  /\ \E due \in (now + 1)..MaxTime :
       /\ arm' = arm + 1
       /\ resMem' = <<arm + 1, due>>
       /\ \/ resDisk' = <<arm + 1, due>>
          \/ Limit("saveFail") /\ UNCHANGED resDisk
  /\ UNCHANGED <<switchOn, resFiring, resSent, resDropped, resLate>>
  /\ UNCHANGED <<now, up, disk, mem, made, created, ticking, tried, blocked,
                 firing, sent, cancelled, afterCancel, dropped, unfit, unfitKilled, leapt, steps,
                 restarts>>
  /\ UNCHANGED office

\* dropLimitResume: the agent works again, is killed, or the conversation
\* changes; dropAllLimitResumes: the switch goes off.
DropResume ==
  /\ Idle
  /\ Fam("resume")
  /\ resMem # NoRes
  /\ steps < MaxSteps
  /\ steps' = steps + 1
  /\ resDropped' = [resDropped EXCEPT ![resMem[1]] = TRUE]
  /\ resMem' = NoRes
  /\ \/ resDisk' = IF Bug("dropMemOnly") THEN resDisk ELSE NoRes
     \/ Limit("saveFail") /\ UNCHANGED resDisk
  \* The agent works again or its conversation changes; or the switch
  \* goes off.
  /\ \/ UNCHANGED switchOn
     \/ switchOn' = FALSE
  /\ UNCHANGED <<resFiring, arm, resSent, resLate>>
  /\ UNCHANGED <<now, up, disk, mem, made, created, ticking, tried, blocked,
                 firing, sent, cancelled, afterCancel, dropped, unfit,
                 unfitKilled, leapt, restarts>>
  /\ UNCHANGED office

\* fireLimitResume: due; cleared (memory and disk) before the send.
FireResume ==
  /\ Idle
  /\ Fam("resume")
  /\ resMem # NoRes
  /\ now >= resMem[2]
  /\ IF Bug("sendThenDrop")
     THEN \* The send first; the clear follows (ResumeClear).
          /\ resSent' = [resSent EXCEPT ![resMem[1]] = @ + 1]
          /\ resLate' = (resLate \/ resDropped[resMem[1]])
          /\ resFiring' = resMem[1]
          /\ UNCHANGED <<resMem, resDisk>>
     ELSE /\ resMem' = NoRes
          /\ \/ resDisk' = NoRes
             \/ Limit("saveFail") /\ UNCHANGED resDisk
          /\ resFiring' = resMem[1]
          /\ UNCHANGED <<resSent, resLate>>
  /\ UNCHANGED <<switchOn, arm, resDropped>>
  /\ UNCHANGED <<now, up, disk, mem, made, created, ticking, tried, blocked,
                 firing, sent, cancelled, afterCancel, dropped, unfit, unfitKilled, leapt, steps,
                 restarts>>
  /\ UNCHANGED office

\* The rest of the same synchronous block: limitResumeSkipReason, then the
\* enqueue (a stopped or gone agent takes nothing).
ResumeSend ==
  /\ up /\ resFiring # 0
  /\ ~ticking /\ firing = "none"
  /\ IF Bug("sendThenDrop")
     THEN /\ resMem' = NoRes /\ resDisk' = NoRes
          /\ UNCHANGED <<resSent, resLate>>
     ELSE /\ IF switchOn /\ recv = "live"
             THEN /\ resSent' = [resSent EXCEPT ![resFiring] = @ + 1]
                  /\ resLate' = (resLate \/ resDropped[resFiring])
             ELSE UNCHANGED <<resSent, resLate>>
          /\ UNCHANGED <<resMem, resDisk>>
  /\ resFiring' = 0
  /\ UNCHANGED <<switchOn, arm, resDropped>>
  /\ UNCHANGED <<now, up, disk, mem, made, created, ticking, tried, blocked,
                 firing, sent, cancelled, afterCancel, dropped, unfit, unfitKilled, leapt, steps,
                 restarts>>
  /\ UNCHANGED office

\* ---------------------------------------------------------------------------
\* Office changes (bounded by MaxSteps).
Change ==
  /\ Idle
  /\ steps < MaxSteps
  /\ steps' = steps + 1
  /\ \/ /\ Fam("recv")
        /\ recv # "gone"
        /\ \E st \in RecvStates \ {recv, "gone"} : recv' = st
        /\ UNCHANGED <<fits, packed, senderLive>>
        /\ UNCHANGED resKeep
     \/ /\ Fam("recv")
        /\ recv # "gone"
        /\ recv' = "gone"
        \* A kill of r drops its pending resume (dropLimitResume).
        /\ resMem' = NoRes
        /\ resDisk' = NoRes
        /\ resDropped' = IF resMem # NoRes
                         THEN [resDropped EXCEPT ![resMem[1]] = TRUE]
                         ELSE resDropped
        /\ UNCHANGED <<fits, packed, senderLive>>
        /\ UNCHANGED <<switchOn, resFiring, arm, resSent, resLate>>
     \/ /\ Fam("fit") /\ fits' = ~fits
        /\ UNCHANGED <<recv, packed, senderLive>> /\ UNCHANGED resKeep
     \/ /\ Fam("fit") /\ packed' = ~packed
        /\ UNCHANGED <<recv, fits, senderLive>> /\ UNCHANGED resKeep
     \/ /\ Fam("kill") /\ senderLive /\ senderLive' = FALSE
        /\ UNCHANGED <<recv, fits, packed>> /\ UNCHANGED resKeep
  /\ UNCHANGED <<now, up, disk, mem, made, created, ticking, tried, blocked,
                 firing, sent, cancelled, afterCancel, dropped, unfit,
                 unfitKilled, leapt, restarts>>

\* The clock moves between ticks (the tick runs every 30 s; a time step is
\* longer). It moves while the server is down too.
Advance ==
  /\ (Idle \/ ~up)
  /\ now < MaxTime
  /\ now' = now + 1
  /\ UNCHANGED <<up, disk, mem, made, created, ticking, tried, blocked,
                 firing, sent, cancelled, afterCancel, dropped, unfit, unfitKilled, leapt, steps,
                 restarts>>
  /\ UNCHANGED office /\ UNCHANGED resKeep

\* Any other persistAll of the office (agents.json holds every agent):
\* it writes r's resume as memory holds it.
PersistAll ==
  /\ Idle
  /\ Fam("resume")
  /\ Limit("saveFail")
  /\ resDisk # resMem
  /\ resDisk' = resMem
  /\ UNCHANGED <<switchOn, resMem, resFiring, arm, resSent, resDropped,
                 resLate>>
  /\ UNCHANGED <<now, up, disk, mem, made, created, ticking, tried, blocked,
                 firing, sent, cancelled, afterCancel, dropped, unfit,
                 unfitKilled, leapt, steps, restarts>>
  /\ UNCHANGED office

\* A restart: memory is gone; the files stay. With "crash" it comes at any
\* step, else only between requests and ticks (a clean stop).
Crash ==
  /\ up
  /\ Limit("crash") \/ Idle
  /\ restarts < MaxRestarts
  /\ restarts' = restarts + 1
  /\ up' = FALSE
  /\ ticking' = FALSE
  /\ firing' = "none"
  /\ resFiring' = 0
  /\ UNCHANGED <<now, disk, mem, made, created, tried, blocked, sent,
                 cancelled, afterCancel, dropped, unfit, unfitKilled, leapt, steps>>
  /\ UNCHANGED office
  /\ UNCHANGED <<switchOn, resDisk, resMem, arm, resSent, resDropped,
                 resLate>>

\* Boot: the manager loads the entry list; restoreLimitResume loads a
\* pending resume while the switch is on (its timer waits for the boot
\* delay too).
Boot ==
  /\ ~up
  /\ up' = TRUE
  /\ mem' = disk
  /\ resMem' = IF switchOn /\ recv # "gone" THEN resDisk ELSE NoRes
  /\ UNCHANGED <<now, disk, made, created, ticking, tried, blocked, firing,
                 sent, cancelled, afterCancel, dropped, unfit, unfitKilled, leapt, steps,
                 restarts>>
  /\ UNCHANGED office
  /\ UNCHANGED <<switchOn, resDisk, resFiring, arm, resSent, resDropped,
                 resLate>>

Next ==
  \/ \E e \in Entries : Schedule(e) \/ Cancel(e) \/ TickEntry(e)
                        \/ RemoveFirst(e)
  \/ TickStart \/ TickEnd \/ FireRemove
  \/ ArmResume \/ DropResume \/ FireResume \/ ResumeSend
  \/ PersistAll \/ Change \/ Advance \/ Crash \/ Boot

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties (README "What it proves").

\* An entry reaches the receiver's queue at most once.
RefireGap == Gap("refireAfterCrash") \/ Gap("refireAfterFailedSave")
AtMostOnce == RefireGap \/ \A e \in Entries : sent[e] <= 1

\* No copy is handed over after an ok cancel.
NoDeliveryAfterCancel == \A e \in Entries : ~afterCancel[e]

\* A cancel that answered ok was never delivered.
CancelHonest ==
  RefireGap \/ \A e \in Entries : cancelled[e] => sent[e] = 0

\* Nothing vanishes: an accepted entry that was neither delivered,
\* cancelled nor dropped is still in the list, on disk or in memory, or
\* is being handed over.
NoLoss ==
  \A e \in Entries :
    (made[e] = "ok" /\ sent[e] = 0 /\ ~cancelled[e] /\ dropped[e] = "no")
      => (disk[e] # None \/ mem[e] # None)

\* A delivered copy reached a receiver inside the sender's pack (whether the
\* sender is live or killed).
FitAtFire == ~unfit /\ (Gap("killedSenderUnfit") \/ ~unfitKilled)

\* Per receiver, a due entry never overtakes an earlier one that waits.
NoLeapfrog == ~leapt

\* The sender's pending entries stay within the quota, in the list it reads
\* (a restart reloads the file).
QuotaHolds ==
  Cardinality({e \in Entries : mem[e] # None}) <= Quota

\* One usage-limit stop sends at most one resume, and none once its resume
\* was dropped.
ResumeOnce == Gap("resumeFailedSave") \/ \A a \in Arms : resSent[a] <= 1
NoResumeAfterDrop == Gap("resumeFailedSave") \/ ~resLate

\* ---------------------------------------------------------------------------
\* Witnesses: each must be reachable (check.sh expects each violated).
W_Delivered == ~(\E e \in Entries : sent[e] = 1 /\ dropped[e] = "no")
W_Cancelled == ~(\E e \in Entries : cancelled[e] /\ sent[e] = 0)
W_DropFit == ~(\E e \in Entries : dropped[e] = "fit")
W_DropGone == ~(\E e \in Entries : dropped[e] = "gone")
W_DropDeadline == ~(\E e \in Entries : dropped[e] = "deadline")
\* A later due entry waits behind an earlier one that r refused for now.
W_Waits == ~(ticking /\ blocked /\ \E e \in Entries : Due(e) /\ e \notin tried)
W_Quota == ~(\E e \in Entries : made[e] = "quota")
W_KilledSender == ~(\E e \in Entries : sent[e] = 1 /\ ~senderLive)
W_DeliveredAfterRestart ==
  ~(\E e \in Entries : sent[e] = 1 /\ restarts > 0 /\ made[e] = "ok")
W_ResumeSent == ~(\E a \in Arms : resSent[a] = 1)
W_ResumeAfterRestart == ~(\E a \in Arms : resSent[a] = 1 /\ restarts > 0)
W_ResumeDropped == ~(\E a \in Arms : resDropped[a])

StateBound == TRUE
=============================================================================
