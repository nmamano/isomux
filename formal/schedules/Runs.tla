-------------------------------- MODULE Runs --------------------------------
(***************************************************************************)
(* Schedule runs (server/cronjob-manager.ts, server/cron-agent-fire.ts):   *)
(* the slots of one job, its triggers, the checks at a run start, the      *)
(* usage-limit wait, the failure notices and restarts. See                 *)
(* formal/schedules/README.md.                                             *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

\* BEGIN CONFORMANCE
\* Each name is a fact of today's code that a test pins
\* (formal/schedules/conformance.test.ts). A fact that names a gap turns
\* red when the gap is fixed: then take the gap out of KnownGaps.
\*
\* fire() writes the run's row, then moves the job past the slot and saves
\* it (FireSlot.commit): "rowThenSave". A crash between leaves the slot
\* with its row, which the boot checks (BOOT_SLOT_CHECK).
TICK_ORDER == "rowThenSave"
\* A row that cannot be written throws: nothing starts, in every trigger,
\* and the tick keeps the slot for its next run.
ROW_SAVE == "throws"
\* The boot moves an overdue slot that has its row (slotAt) past it, as the
\* tick did after that row; a slot with no row is the catch-up.
BOOT_SLOT_CHECK == "skipSlotWithRow"
\* The run starts that come after an await that follows the limit check,
\* and check the limits again after their last await, in the same step as
\* the start, so a demotion or a pack save inside the await refuses the
\* run: an isolated member's session, and an office session that waits for
\* the first token of an MCP server after a restart (startAfterChecks); an
\* isolated member's command (fireCommandJob), and the send of a job with a
\* target agent (deliverCronjobToAgent).
RECHECK_AFTER_AWAIT ==
  {"memberSession", "memberCommand", "officeSession", "target"}
\* The failure notice: due at the first unattended failure in a row, then
\* after every NOTICE_EVERY more (cronjob-failure-notice.ts noticeDue).
NOTICE_EVERY == 5
\* The triggers that count in a failure streak (unattended).
UNATTENDED == {"scheduled", "webhook"}
\* Turning the job on (updateCronjob) moves it to its first slot after now,
\* from its last fire: "afterNow". The slots that passed while it was off
\* get no run.
TURN_ON_NEXT == "afterNow"
\* A run's end whose row cannot be saved stays in memory; each tick and each
\* later run start or end tries it again, in end order. The run's notice is
\* counted and sent after the save.
END_SAVE == "retried"
\* A notice that cannot be saved (the agent's queue, the member's ask) stays
\* in memory, and each tick sends it again until it is taken.
NOTICE_SAVE == "retried"
\* END CONFORMANCE

CONSTANTS
    Bugs,          \* defects put back (README "Mutants")
    KnownGaps,     \* gaps the board tracks; a property excuses only these
    Limits,        \* faults: "crash" (a restart at any step), "saveFail"
    Families,      \* changes a model runs (README "Models")
    Kind,          \* "session" | "command" | "target"
    Host,          \* "office" | "member" (an isolated member's OS user)
    Timed,         \* the job has slots (interval or daily); else "none"
    Period,        \* clock steps between two slots
    MaxTime,       \* the last clock value
    MaxRuns,       \* runs per behaviour
    MaxSteps,      \* changes per behaviour
    MaxRestarts

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps
Limit(l) == l \in Limits
Fam(f) == f \in Families

ASSUME TICK_ORDER = "rowThenSave" /\ NOTICE_EVERY >= 1
ASSUME TURN_ON_NEXT = "afterNow"
ASSUME END_SAVE = "retried" /\ NOTICE_SAVE = "retried"
ASSUME Kind \in {"session", "command", "target"} /\ Host \in {"office", "member"}

\* Where the check and the start of a run are apart (an await between).
Split == \/ Host = "member" /\ Kind \in {"session", "command"}
         \/ Kind = "target"
SplitSite ==
  IF Kind = "target" THEN "target"
  ELSE IF Kind = "session" THEN "memberSession" ELSE "memberCommand"
ASSUME Split => SplitSite \in RECHECK_AFTER_AWAIT
\* An office session run may wait between its checks and its start
\* (mcpStartWait); one with nothing to wait for checks and starts in one step.
MayWait == Fam("mcpWait")
ASSUME MayWait => /\ Host = "office" /\ Kind = "session"
                  /\ "officeSession" \in RECHECK_AFTER_AWAIT

\* A pack of the owner stops a job that runs in a folder (packRefusal); a
\* job with a target agent runs in none.
PackApplies == Kind # "target"

Null == 0
Runs == 1..MaxRuns
Times == 1..(MaxTime + Period)
Statuses == {"none", "running", "completed", "failed", "skipped", "cut"}

VARIABLES
    now, up,
    jm,         \* the job in memory: [on, next, last, wait, owait]: the resets
                \* of the member's own limit and of the office's
    cover,      \* the sign-in the job's next run starts on (Fam "cover",
                \* provider-fallback.ts): "none" (no fallback can apply) |
                \* "own" (the member's, the office's behind it) | "office"
    jd,         \* the job in cronjobs.json
    rowOf,      \* run -> its row in runs.json: [st, trig, slot, at] or none
    nRuns,      \* runs started (row or not)
    phase,      \* run -> "none" | "check" (before the member's check) |
                \*   "await" (checked, awaiting the start) | "running" | "done"
                \*   | "packEnded" (done: a pack save ended it)
                \*   | "lateRefused" (done: the recheck after the await)
    trig,       \* run -> its trigger
    slotOf,     \* run -> the slot a scheduled run fires (0 otherwise)
    pending,    \* a slot tick saved and whose fire has not run yet, or 0
    makerOk,    \* the maker agent's limits allow the job now (live, or as
                \* killed: lifecycle owns that relation)
    noPack,     \* the owner has no permission pack now
    badStart,   \* a run started in the check's own step while the checks
                \* refuse it
    lateBad,    \* a run started after an await while the checks refuse it
    catchUp,    \* the boot kept an overdue slot
    caught,     \* a tick fired a slot the boot kept
    waitOver,   \* a tick fired the slot a wait held back
    refusedSeen,\* a fire was refused by the checks
    consumed,   \* slots tick moved the job past
    firedAt,    \* time -> scheduled fires that did not skip
    waitBroken, \* a scheduled run started before the wait was over
    lastFire,   \* the time of the last scheduled fire, or 0
    tooSoon,    \* two scheduled fires closer than a period
    onAt,       \* the last turn-on: [at: its time or 0, overdue: the slot
                \* the job named then had passed]
    onCaught,   \* the tick took a slot at or before the last turn-on
    notices,    \* run -> failure notices sent for it
    unsaved,    \* the ends whose row is not saved, in end order: [r, st]
    unsent,     \* the run whose notice waits for the disk, or 0
    endSt,      \* ghost: run -> how it really ended, saved or not
    due,        \* ghost: the runs whose real end makes a notice due
    noticeBad,  \* a notice went to a run with none due, or twice
    stuck,      \* a tick with a disk that works left an end or a notice
    late,       \* what a tick's retry did: "end", "notice"
    steps, restarts

noticeVars == <<unsaved, unsent, endSt, due, noticeBad, stuck, late>>

vars == <<now, up, cover, jm, jd, rowOf, nRuns, phase, trig, slotOf, pending,
          makerOk, noPack, badStart, lateBad, catchUp, caught,
          waitOver, refusedSeen, consumed, firedAt, waitBroken, lastFire,
          tooSoon, onAt, onCaught, notices, noticeVars, steps, restarts>>

NoRow == [st |-> "none", trig |-> "none", slot |-> 0, at |-> 0]

\* nextScheduledFire for an interval: the first anchor + k * Period after t.
NextAfter(anchor, t) ==
  IF ~Timed THEN Null
  ELSE IF t < anchor THEN anchor + Period
  ELSE anchor + ((t - anchor) \div Period + 1) * Period
\* limitHold: the reset that the next run would meet, or Null. With "office"
\* the code takes the earlier of the office's reset and the member's own; the
\* member's own reset is here the step that ends "office" (Flip).
Held(job) == IF cover = "none" THEN job.wait
             ELSE IF cover = "own" THEN Null ELSE job.owait
\* nextSlot: and not before the usage-limit wait.
NextSlot(job, anchor, t) ==
  LET slot == NextAfter(anchor, t)
      w == Held(job)
  IN IF slot = Null \/ w = Null \/ w <= t \/ Bug("ignoreWait") THEN slot
     ELSE LET after == NextAfter(anchor, w - 1)
          IN IF after > slot THEN after ELSE slot
Anchor(j) == IF j.last = Null THEN 1 ELSE j.last
Past(w) == w = Null \/ w <= now
\* A slot that is due and that nothing holds: it gets its run.
DueFree(j) == j.next # Null /\ j.next <= now /\ Past(Held(j))
\* alignedSlot: the job's next slot when a wait begins or ends between fires.
AlignedSlot(j) ==
  IF ~Timed \/ DueFree(j) THEN j.next ELSE NextSlot(j, Anchor(j), now)
\* realignSlot, which tick() runs before it looks for a due slot: a wait that
\* began or ended without a run moves the next slot.
Realigned(j) ==
  IF \/ ~Timed \/ ~j.on \/ j.next = Null
     \/ Past(j.wait) /\ Past(j.owait)
     \/ Bug("neverLift") /\ Past(Held(j))
  THEN j
  ELSE [j EXCEPT !.next = AlignedSlot(j)]
Aligned == Bug("noRealign") \/ Realigned(jm) = jm

Created == 1
Init ==
  /\ now = 1
  /\ up = TRUE
  /\ jm = [on |-> TRUE, next |-> NextAfter(Created, Created), last |-> Null,
           wait |-> Null, owait |-> Null]
  /\ cover = "none"
  /\ jd = jm
  /\ rowOf = [r \in Runs |-> NoRow]
  /\ nRuns = 0
  /\ phase = [r \in Runs |-> "none"]
  /\ trig = [r \in Runs |-> "none"]
  /\ slotOf = [r \in Runs |-> 0]
  /\ pending = 0
  /\ makerOk = TRUE
  /\ noPack = TRUE
  /\ badStart = FALSE
  /\ lateBad = FALSE
  /\ catchUp = FALSE
  /\ caught = FALSE
  /\ waitOver = FALSE
  /\ refusedSeen = FALSE
  /\ consumed = {}
  /\ firedAt = [t \in 1..MaxTime |-> 0]
  /\ waitBroken = FALSE
  /\ lastFire = 0
  /\ tooSoon = FALSE
  /\ onAt = [at |-> 0, overdue |-> FALSE]
  /\ onCaught = FALSE
  /\ notices = [r \in Runs |-> 0]
  /\ unsaved = <<>>
  /\ unsent = 0
  /\ endSt = [r \in Runs |-> "none"]
  /\ due = {}
  /\ noticeBad = FALSE
  /\ stuck = FALSE
  /\ late = {}
  /\ steps = 0
  /\ restarts = 0

\* A save of the job: written, or (saveFail) caught and logged.
SaveJob(j) == \/ jd' = j
              \/ Limit("saveFail") /\ UNCHANGED jd

\* The checks at a run start (limitRefusal, memberLimitCheck and its
\* recheck).
ChecksPass == makerOk /\ (noPack \/ ~PackApplies)

\* A scheduled session, command or member run in flight makes the next slot
\* a skip (scheduledInFlight); a send to an agent never does.
InFlight ==
  \E r \in Runs : trig[r] = "scheduled" /\ phase[r] \in {"check", "await", "running"}
                  /\ Kind # "target"
Idle == up /\ pending = 0

Free == nRuns < MaxRuns
New == nRuns + 1

\* Run start: record the start against what the checks would say now.
Start(r) == badStart' = (badStart \/ ~ChecksPass)

\* A row as appendRun writes it: `at` is its start time (startedAt).
RowRec(st, tg, sl) == [st |-> st, trig |-> tg, slot |-> sl, at |-> now]

\* The row write of run r when `w` (written); a run whose row write failed
\* goes on only in the rowNotThrown mutant (ROW_SAVE: the write throws and
\* nothing starts, Fire's callers).
Row(w, r, st, tg, sl) ==
  IF w THEN rowOf' = [rowOf EXCEPT ![r] = RowRec(st, tg, sl)]
  ELSE UNCHANGED rowOf

\* ---------------------------------------------------------------------------
\* The failure notice after a run's end (afterRunEnd): the streak counts the
\* unattended failed runs, newest first, back to a completed one; running,
\* skipped, manual and restart-cut runs neither count nor end it. `st` is
\* what is counted: the rows (the code) or the real ends (the property).
StreakAt(st, tg) ==
  LET stop == {p \in Runs : st[p] = "completed"}
      from == IF stop = {} THEN 1
              ELSE (CHOOSE p \in stop : \A p2 \in stop : p2 <= p) + 1
  IN Cardinality({p \in Runs : p >= from /\ st[p] = "failed"
                                          /\ tg[p] \in UNATTENDED})
NoticeDue(k) ==
  IF Bug("noticeEveryFailure") THEN k >= 1
  ELSE IF Bug("noFirstNotice") THEN k >= 2 /\ (k - 1) % NOTICE_EVERY = 0
  ELSE k >= 1 /\ (k - 1) % NOTICE_EVERY = 0

\* The rows, the waiting ends and the notices in one record (a "book"), so
\* that one step can save several ends. Within one step runs.json works or
\* not (okR), and so do the files of a notice (okN).
Oks == IF Limit("saveFail") THEN BOOLEAN ELSE {TRUE}
Book == [rows |-> rowOf, q |-> unsaved, un |-> unsent, nt |-> notices,
         es |-> endSt, due |-> due, bad |-> noticeBad]
SetBook(b) ==
  /\ rowOf' = b.rows /\ unsaved' = b.q /\ unsent' = b.un
  /\ notices' = b.nt /\ endSt' = b.es /\ due' = b.due
  /\ noticeBad' = b.bad

\* The real end of run r, a ghost: what the notices must follow.
RealEnd(b, r, st, tg) ==
  LET es2 == [b.es EXCEPT ![r] = st]
      k == StreakAt(es2, tg)
  IN [b EXCEPT !.es = es2,
        !.due = IF st = "failed" /\ tg[r] \in UNATTENDED
                   /\ k >= 1 /\ (k - 1) % NOTICE_EVERY = 0
                THEN @ \cup {r} ELSE @]

\* The notice of run r goes out, or waits (NOTICE_SAVE). One notice waits per
\* job: a newer one takes the place of the older, which is due no more.
Send(b, r, okN) ==
  IF okN
  THEN [b EXCEPT !.un = 0, !.nt[r] = @ + 1, !.due = @ \ ({b.un} \ {r}),
          !.bad = @ \/ r \notin b.due \/ b.nt[r] > 0]
  ELSE [b EXCEPT !.un = IF Bug("noticeNotKept") THEN 0 ELSE r,
          !.due = @ \ ({b.un} \ {r})]

\* afterRunEnd for run r, whose row now says st. card: the member's shared
\* card (server/opencode-outages.ts) tells this failure. A completed run and
\* a failure on the card drop a waiting notice (the member's ask would be
\* closed now). A notice on the card opens no ask, so it never waits.
After(b, r, st, tg, okN, card) ==
  LET b1 == IF st = "completed" \/ card
            THEN [b EXCEPT !.un = 0, !.due = @ \ {b.un}] ELSE b
  IN IF st = "failed" /\ tg[r] \in UNATTENDED
        /\ NoticeDue(StreakAt([p \in Runs |-> b.rows[p].st], tg))
        /\ ~(card /\ Bug("cardNotSent"))
     THEN Send(b1, r, okN \/ card) ELSE b1

\* The waiting ends, first to last, each saved and then told (saveEnds).
RECURSIVE SaveEnds(_, _, _)
SaveEnds(b, tg, okN) ==
  IF b.q = <<>> THEN b
  ELSE LET e == Head(b.q)
           b1 == [b EXCEPT !.q = Tail(@), !.rows[e.r].st = e.st]
       IN SaveEnds(After(b1, e.r, e.st, tg, okN, e.card), tg, okN)
TrySave(b, tg, okR, okN) ==
  IF okR THEN SaveEnds(b, tg, okN)
  ELSE IF Bug("endNotRetried") THEN [b EXCEPT !.q = <<>>] ELSE b

\* A restart loses what waits. Only those runs are excused: an end that was
\* not saved becomes a run that the restart cut, and a notice that waited is
\* due no more.
Waiting(b) == {b.q[i].r : i \in 1..Len(b.q)}
Lost(b) ==
  [b EXCEPT !.q = <<>>, !.un = 0,
     !.es = [r \in Runs |-> IF r \in Waiting(b) THEN "cut" ELSE b.es[r]],
     !.due = @ \ (Waiting(b) \cup {b.un})]

\* The end of run r with status st, in phase ph (endRun). A row that is not
\* on disk takes no update, and then no notice and no wait follow. The
\* usage-limit wait does not wait for the save of the row. Whether the shared
\* card tells a failed session run is read at the end, not at the save, and
\* left open here.
Cards(st) == IF Kind = "session" /\ st = "failed" THEN BOOLEAN ELSE {FALSE}
EndRunAs(r, st, limitAt, ph) ==
  LET has == rowOf[r].st = "running"
      b1 == RealEnd(Book, r, st, trig)
      Told(card) ==
        [b1 EXCEPT !.q = Append(@, [r |-> r, st |-> st, card |-> card])]
  IN
  /\ phase' = [phase EXCEPT ![r] = ph]
  /\ IF has
     THEN \E okR, okN \in Oks, card \in Cards(st) :
            SetBook(TrySave(Told(card), trig, okR, okN))
     ELSE SetBook(Book)
  /\ UNCHANGED <<stuck, late>>
  \* recordLimitStop (a limit stop of a session that had a row): of the
  \* member's own sign-in, or of the office's. Which one a run started on is
  \* left open, so both can come at any time of Fam "cover".
  /\ IF has /\ limitAt # Null /\ Timed
     THEN \E office \in (IF Fam("cover") THEN BOOLEAN ELSE {FALSE}) :
          LET j1 == IF office
                    THEN [jm EXCEPT !.owait = IF @ > limitAt THEN @ ELSE limitAt]
                    ELSE [jm EXCEPT !.wait = IF @ > limitAt THEN @ ELSE limitAt]
              raised == NextSlot(j1, Anchor(j1), now)
              j2 == IF Bug("noRaise") THEN j1
                    ELSE IF Bug("endMovesDue")
                    THEN [j1 EXCEPT !.next = IF raised > @ THEN raised ELSE @]
                    ELSE [j1 EXCEPT !.next = AlignedSlot(j1)]
          IN /\ jm' = j2 /\ SaveJob(j2)
     ELSE UNCHANGED <<jm, jd>>

\* The end of run r in the phase "done".
EndRun(r, st, limitAt) == EndRunAs(r, st, limitAt, "done")

\* ---------------------------------------------------------------------------
\* fire() sets refusedSeen only in its refused branch.
\* fire(): the row, then the checks and the start. The office host checks
\* and starts in one synchronous step; the split paths record the run and
\* start after an await.
\* The ends that wait are saved before the row (the same file, the same
\* step). `crash`: the server stops right after the row.
FireAs(tg, sl, w, crash) ==
  LET tg2 == [trig EXCEPT ![New] = tg]
      b0 == IF Bug("rowBeforeEnds") THEN Book ELSE TrySave(Book, trig, w, TRUE)
      b0N == IF Bug("rowBeforeEnds") THEN Book ELSE TrySave(Book, trig, w, FALSE)
      Put(b, st) == IF w THEN [b EXCEPT !.rows[New] = RowRec(st, tg, sl)] ELSE b
      Fin(b) == SetBook(IF crash THEN Lost(b) ELSE b)
      Base == {b0} \cup (IF FALSE \in Oks THEN {b0N} ELSE {})
  IN
  /\ Free
  /\ nRuns' = New
  /\ trig' = tg2
  /\ slotOf' = [slotOf EXCEPT ![New] = sl]
  /\ UNCHANGED <<stuck, late>>
  /\ IF Host = "member" /\ Kind # "target"
     THEN \* The row first; the check through the member's host after an await.
          /\ \E b \in Base : Fin(Put(b, "running"))
          /\ phase' = [phase EXCEPT ![New] = "check"]
          /\ UNCHANGED <<badStart, refusedSeen>>
     ELSE IF ChecksPass \/ Bug("noCheck")
     THEN /\ \E b \in Base : Fin(Put(b, "running"))
          /\ \/ /\ Split \/ MayWait
                /\ phase' = [phase EXCEPT ![New] = "await"]
                /\ UNCHANGED badStart
             \/ /\ ~Split
                /\ phase' = [phase EXCEPT ![New] = "running"] /\ Start(New)
          /\ UNCHANGED refusedSeen
     ELSE \* Refused: the row is written ended failed, and afterRunEnd runs.
          /\ IF w
             THEN \E okN \in Oks :
                    LET b1 == IF okN THEN b0 ELSE b0N
                        b2 == RealEnd(Put(b1, "failed"), New, "failed", tg2)
                    IN Fin(After(b2, New, "failed", tg2, okN, FALSE))
             ELSE SetBook(Book)
          /\ phase' = [phase EXCEPT ![New] = "done"]
          /\ refusedSeen' = TRUE
          /\ UNCHANGED badStart

\* fire() with its row written; with a failed write only in the rowNotThrown
\* mutant (the code throws, and the caller starts nothing).
Fire(tg, sl) ==
  \/ FireAs(tg, sl, TRUE, FALSE)
  \/ Limit("saveFail") /\ Bug("rowNotThrown") /\ FireAs(tg, sl, FALSE, FALSE)

\* The row write throws (ROW_SAVE): nothing of the run exists.
FireThrows == Limit("saveFail") /\ ~Bug("rowNotThrown")

\* The job after a scheduled fire now (the tick's fields): the last fire,
\* the end of a wait it held back, the next slot; saved.
FireFields(j, t) ==
  LET j1 == [j EXCEPT !.last = t,
               !.wait = IF @ # Null /\ t >= @ THEN Null ELSE @,
               !.owait = IF @ # Null /\ t >= @ THEN Null ELSE @]
  IN [j1 EXCEPT !.next = NextSlot(j1, t, t)]
Commit == jm' = FireFields(jm, now) /\ SaveJob(FireFields(jm, now))

\* The record of a scheduled fire of slot sl now, for the properties.
Fired(sl) ==
  /\ caught' = (caught \/ catchUp)
  /\ catchUp' = FALSE
  /\ waitOver' = (waitOver \/ (jm.wait # Null /\ now >= jm.wait))
  /\ consumed' = consumed \cup {sl}
  /\ firedAt' = [firedAt EXCEPT ![now] = @ + 1]
  /\ waitBroken' = (waitBroken \/ (Held(jm) # Null /\ now < Held(jm)))
  /\ tooSoon' = (tooSoon \/ (lastFire # 0 /\ now - lastFire < Period))
  /\ lastFire' = now

\* The member's check, after the first await (memberRunChecks; for a
\* command, inside fireCommandJob's async part).
MemberCheck(r) ==
  /\ UNCHANGED cover
  /\ up /\ pending = 0
  /\ phase[r] = "check"
  /\ IF ChecksPass
     THEN /\ phase' = [phase EXCEPT ![r] = "await"]
          /\ UNCHANGED <<rowOf, notices, noticeVars, jm, jd>>
     ELSE EndRun(r, "failed", Null)
  /\ UNCHANGED <<now, up, nRuns, trig, slotOf, pending, makerOk, noPack,
                 badStart, lateBad, catchUp, caught, waitOver,
                 refusedSeen, consumed, firedAt, waitBroken, lastFire, tooSoon, onAt, onCaught,
                 steps, restarts>>

\* The start after the last await: the checks again, in the start's own
\* step; a refusal ends the run failed.
LateStart(r) ==
  /\ UNCHANGED cover
  /\ up /\ pending = 0
  /\ phase[r] = "await"
  /\ IF ~Bug("noRecheck") /\ ~ChecksPass
     THEN /\ EndRunAs(r, "failed", Null, "lateRefused")
          /\ UNCHANGED lateBad
     ELSE /\ phase' = [phase EXCEPT ![r] = "running"]
          /\ lateBad' = (lateBad \/ ~ChecksPass)
          /\ UNCHANGED <<rowOf, notices, noticeVars, jm, jd>>
  /\ UNCHANGED <<now, up, nRuns, trig, slotOf, pending, makerOk, noPack,
                 badStart, catchUp, caught, waitOver, refusedSeen,
                 consumed, firedAt, waitBroken, lastFire, tooSoon, onAt, onCaught, steps,
                 restarts>>

\* A run ends: completed, failed, timed out (failed here), or stopped by a
\* usage limit that resets at a later time.
End(r) ==
  /\ UNCHANGED cover
  /\ up /\ pending = 0
  /\ phase[r] = "running"
  /\ \/ EndRun(r, "completed", Null)
     \/ EndRun(r, "failed", Null)
     \/ /\ Kind = "session" /\ Fam("wait")
        /\ \E at \in (now + 1)..(now + Period) : EndRun(r, "failed", at)
  \* A due slot that the end moves while nothing holds it: a slot the job is
  \* past, for NoSlotLost.
  /\ consumed' = IF jm.on /\ jm'.next # jm.next
                      /\ DueFree([jm' EXCEPT !.next = jm.next])
                 THEN consumed \cup {jm.next} ELSE consumed
  /\ UNCHANGED <<now, up, nRuns, trig, slotOf, pending, makerOk, noPack,
                 badStart, lateBad, catchUp, caught, waitOver,
                 refusedSeen, firedAt, waitBroken, lastFire, tooSoon, onAt, onCaught,
                 steps, restarts>>

\* ---------------------------------------------------------------------------
\* tick(): a due slot of a job that is on. A skip writes its row and moves
\* the job past the slot in one step; a fire is TickFire, in the same
\* synchronous block (pending names its slot). A row write that throws
\* (FireThrows) changes nothing: the slot stays for the next tick.
Tick ==
  /\ UNCHANGED cover
  /\ Idle
  /\ Timed
  /\ Aligned
  /\ jm.on /\ jm.next # Null /\ now >= jm.next
  /\ onCaught' = (onCaught \/ (onAt.at # 0 /\ jm.next <= onAt.at))
  /\ IF InFlight /\ ~Bug("noSkip")
     THEN \* A skipped row; the next slot from the last fire.
          LET j2 == [jm EXCEPT !.next = NextSlot(jm,
                       IF jm.last = Null THEN Created ELSE jm.last, now)]
          IN /\ Free
             /\ \E w \in (IF Limit("saveFail") /\ Bug("rowNotThrown")
                          THEN BOOLEAN ELSE {TRUE}) :
                  Row(w, New, "skipped", "scheduled", jm.next)
             /\ nRuns' = New
             /\ trig' = [trig EXCEPT ![New] = "scheduled"]
             /\ slotOf' = [slotOf EXCEPT ![New] = jm.next]
             /\ phase' = [phase EXCEPT ![New] = "done"]
             /\ consumed' = consumed \cup {jm.next}
             /\ jm' = j2 /\ SaveJob(j2)
             /\ UNCHANGED <<pending, firedAt, waitBroken, lastFire, tooSoon,
                            caught, catchUp, waitOver>>
     ELSE IF Bug("saveThenRow")
     THEN \* The old order: the next slot saved, then the row (TickFire).
          /\ Commit
          /\ Fired(jm.next)
          /\ pending' = jm.next
          /\ UNCHANGED <<nRuns, trig, slotOf, rowOf, phase>>
     ELSE /\ pending' = jm.next
          /\ UNCHANGED <<jm, jd, nRuns, trig, slotOf, rowOf, phase, catchUp,
                         caught, waitOver, consumed, firedAt, waitBroken,
                         lastFire, tooSoon>>
  /\ UNCHANGED <<now, up, makerOk, noPack, badStart, lateBad,
                 refusedSeen, notices, noticeVars, steps, restarts,
                 onAt>>

\* The step of tick() before that (Realigned), saved.
Realign ==
  /\ Idle
  /\ ~Aligned
  /\ jm' = Realigned(jm) /\ SaveJob(Realigned(jm))
  /\ UNCHANGED <<now, up, cover, rowOf, nRuns, phase, trig, slotOf, pending,
                 makerOk, noPack, badStart, lateBad, catchUp, caught, waitOver,
                 refusedSeen, consumed, firedAt, waitBroken, lastFire, tooSoon,
                 onAt, onCaught, notices, noticeVars, steps, restarts>>

\* The owner turns the fallback on or off, a sign-in comes or goes, or the
\* member's limit starts or ends: at any step but inside a tick, also while
\* the server is down.
Flip ==
  /\ Fam("cover") /\ pending = 0
  /\ steps < MaxSteps
  /\ steps' = steps + 1
  /\ cover' \in {"none", "own", "office"} \ {cover}
  /\ UNCHANGED <<now, up, jm, jd, rowOf, nRuns, phase, trig, slotOf, pending,
                 makerOk, noPack, badStart, lateBad, catchUp, caught, waitOver,
                 refusedSeen, consumed, firedAt, waitBroken, lastFire, tooSoon,
                 onAt, onCaught, notices, noticeVars, restarts>>

\* The fire of the slot `pending`: fire() writes the row, then commit
\* (FireSlot.commit) moves the job past the slot and saves it, then the run
\* starts; only a crash comes between the row and the commit (the boot slot
\* check then finds the row). A row write that throws starts nothing and
\* leaves the slot.
TickFire ==
  /\ UNCHANGED cover
  /\ up /\ pending # 0
  /\ pending' = 0
  /\ IF Bug("saveThenRow")
     THEN /\ \/ Fire("scheduled", pending)
             \/ FireThrows /\ UNCHANGED <<nRuns, trig, slotOf, rowOf, phase,
                                          badStart, notices, noticeVars, refusedSeen>>
          /\ UNCHANGED <<jm, jd, catchUp, caught, waitOver, consumed, firedAt,
                         waitBroken, lastFire, tooSoon, up, restarts>>
     ELSE \/ /\ Fire("scheduled", pending)
             /\ Commit
             /\ Fired(pending)
             /\ UNCHANGED <<up, restarts>>
          \/ /\ FireThrows
             /\ UNCHANGED <<nRuns, trig, slotOf, rowOf, phase, badStart,
                            notices, noticeVars, refusedSeen, jm,
                            jd, catchUp, caught, waitOver, consumed, firedAt,
                            waitBroken, lastFire, tooSoon, up, restarts>>
          \/ /\ Limit("crash")
             \* The row is written; a crash comes before the commit.
             /\ restarts < MaxRestarts
             /\ FireAs("scheduled", pending, TRUE, TRUE)
             /\ Fired(pending)
             /\ up' = FALSE
             /\ restarts' = restarts + 1
             /\ UNCHANGED <<jm, jd>>
  /\ UNCHANGED <<now, makerOk, noPack, lateBad, steps, onAt, onCaught>>

\* Run now (a member) and a webhook delivery: no on check, no skip.
Trigger ==
  /\ UNCHANGED cover
  /\ Idle
  /\ Fam("triggers")
  /\ \E tg \in {"manual", "webhook"} : Fire(tg, 0)
  /\ UNCHANGED <<jm, jd, pending>>
  /\ UNCHANGED <<now, up, makerOk, noPack, lateBad, catchUp, caught,
                 waitOver, consumed, firedAt, waitBroken, lastFire, tooSoon, onAt, onCaught,
                 steps, restarts>>

\* ---------------------------------------------------------------------------
\* Changes. The maker's limits move (a demotion, a stricter mode, a kill
\* with its kill-time limits, a revive); a pack save turns the job off and
\* ends its runs (turnOffSchedulesAbovePack); a pack removal; a member's
\* change of the schedule or turning the job off and on (updateCronjob).
\* endJobRuns ends the job's session runs and an isolated member's runs
\* that prepare their start, a command's too. A command that runs is
\* stopped, and its run ends failed once its processes have ended: here End,
\* which may also end it completed. A send ends by itself.
Ended(r) == \/ Kind = "session" /\ phase[r] \in {"check", "await", "running"}
            \/ Kind = "command" /\ phase[r] \in {"check", "await"}
RECURSIVE EndAll(_, _)
EndAll(b, r) ==
  IF r > MaxRuns THEN b
  ELSE EndAll(IF Ended(r) /\ rowOf[r].st = "running"
              THEN [RealEnd(b, r, "failed", trig) EXCEPT
                      !.q = Append(@, [r |-> r, st |-> "failed", card |-> FALSE])]
              ELSE b, r + 1)
Change ==
  /\ UNCHANGED cover
  /\ Idle
  /\ steps < MaxSteps
  /\ steps' = steps + 1
  /\ \/ /\ Fam("maker") /\ makerOk' = ~makerOk
        /\ UNCHANGED <<noPack, jm, jd, rowOf, phase, notices, noticeVars>>
     \/ /\ Fam("pack") /\ noPack /\ noPack' = FALSE
        /\ PackApplies
        \* turnOffCronjob: the runs end first, then the job is off.
        /\ phase' = [r \in Runs |-> IF Ended(r) THEN "packEnded" ELSE phase[r]]
        /\ \E okR, okN \in Oks :
             SetBook(TrySave(EndAll(Book, 1), trig, okR, okN))
        /\ UNCHANGED <<stuck, late>>
        /\ LET j2 == [jm EXCEPT !.on = FALSE] IN jm' = j2 /\ SaveJob(j2)
        /\ UNCHANGED makerOk
     \/ /\ Fam("pack") /\ ~noPack /\ noPack' = TRUE
        /\ UNCHANGED <<makerOk, jm, jd, rowOf, phase, notices, noticeVars>>
     \/ /\ Fam("edit")
        \* A change of the schedule: the wait ends, the next slot from the
        \* last fire.
        /\ LET j2 == [jm EXCEPT !.wait = Null, !.owait = Null,
                         !.next = NextAfter(IF jm.last = Null THEN Created
                                            ELSE jm.last, now)]
           IN jm' = j2 /\ SaveJob(j2)
        /\ UNCHANGED <<makerOk, noPack, rowOf, phase, notices, noticeVars>>
     \/ /\ Fam("cover") /\ jm.owait # Null
        \* A change of the engine or the model: the office's limit was the
        \* earlier one's.
        /\ LET j1 == [jm EXCEPT !.owait = Null]
               j2 == IF Bug("modelKeepsSlot") THEN j1
                     ELSE [j1 EXCEPT !.next = AlignedSlot(j1)]
           IN jm' = j2 /\ SaveJob(j2)
        /\ UNCHANGED <<makerOk, noPack, rowOf, phase, notices, noticeVars>>
     \/ /\ Fam("edit")
        /\ LET j2 == IF ~jm.on
                     THEN \* Turned on: a wait ends, with the first slot
                          \* after now (TURN_ON_NEXT). The turnOnKeepsSlot
                          \* mutant keeps the slot when there is no wait.
                          IF jm.wait = Null /\ Bug("turnOnKeepsSlot")
                          THEN [jm EXCEPT !.on = TRUE]
                          ELSE [jm EXCEPT !.on = TRUE, !.wait = Null, !.owait = Null,
                                  !.next = NextAfter(IF jm.last = Null THEN Created
                                                     ELSE jm.last, now)]
                     ELSE [jm EXCEPT !.on = FALSE]
           IN jm' = j2 /\ SaveJob(j2)
        /\ UNCHANGED <<makerOk, noPack, rowOf, phase, notices, noticeVars>>
  /\ UNCHANGED <<now, up, nRuns, trig, slotOf, pending, badStart, lateBad,
                 catchUp, caught, waitOver, refusedSeen, consumed,
                 firedAt, waitBroken, lastFire, tooSoon, onCaught, restarts>>
  /\ onAt' = IF ~jm.on /\ jm'.on
             THEN [at |-> now, overdue |-> (jm.next # Null /\ jm.next <= now)]
             ELSE onAt

\* tick(), before it fires anything: the ends and then the notice that wait
\* for the disk. `stuck` records a tick that found the disk working and left
\* one behind.
Retry ==
  /\ UNCHANGED cover
  /\ Idle
  /\ unsaved # <<>> \/ unsent # 0
  /\ \E okR, okN \in Oks :
       LET off == Bug("noRetryAfterRestart") /\ restarts > 0
           b1 == IF off THEN Book ELSE TrySave(Book, trig, okR, okN)
           b2 == IF off \/ b1.un = 0 THEN b1 ELSE Send(b1, b1.un, okN)
       IN /\ SetBook(b2)
          /\ stuck' = (stuck \/ (okR /\ okN /\ (b2.q # <<>> \/ b2.un # 0)))
          /\ late' = late \cup (IF Len(b2.q) < Len(unsaved) THEN {"end"} ELSE {})
                          \cup (IF unsent # 0 /\ b2.nt[unsent] > notices[unsent]
                                THEN {"notice"} ELSE {})
  /\ UNCHANGED <<now, up, jm, jd, nRuns, phase, trig, slotOf, pending,
                 makerOk, noPack, badStart, lateBad, catchUp, caught,
                 waitOver, refusedSeen, consumed, firedAt, waitBroken,
                 lastFire, tooSoon, onAt, onCaught, steps, restarts>>

\* The clock: between ticks (a tick runs every minute, a step is longer),
\* and while the server is down.
Advance ==
  /\ UNCHANGED cover
  /\ \/ ~up
     \/ Idle /\ Aligned
        /\ ~(Timed /\ jm.on /\ jm.next # Null /\ now >= jm.next /\ Free)
  /\ now < MaxTime
  /\ now' = now + 1
  /\ UNCHANGED <<up, jm, jd, rowOf, nRuns, phase, trig, slotOf, pending,
                 makerOk, noPack, badStart, lateBad, catchUp, caught,
                 waitOver, refusedSeen, consumed, firedAt, waitBroken,
                 lastFire, tooSoon, onAt, onCaught, notices, noticeVars, steps,
                 restarts>>

\* A restart: with "crash" at any step, else between steps.
Crash ==
  /\ UNCHANGED cover
  /\ up
  /\ Limit("crash") \/ Idle
  /\ restarts < MaxRestarts
  /\ restarts' = restarts + 1
  /\ up' = FALSE
  /\ pending' = 0
  /\ SetBook(Lost(Book))
  /\ UNCHANGED <<now, jm, jd, nRuns, phase, trig, slotOf, makerOk,
                 noPack, badStart, lateBad, catchUp, caught, waitOver,
                 refusedSeen, consumed, firedAt, waitBroken, lastFire,
                 tooSoon, onAt, onCaught, stuck, late, steps>>

\* Boot (startCronjobScheduler): load the job; an overdue slot of a job
\* that is on is kept (the catch-up), unless it has its scheduled row
\* (BOOT_SLOT_CHECK): then the job takes the fields the tick gave it after
\* that row, and a next slot that is overdue too is the catch-up. A slot
\* that is not overdue: the next slot from the last fire. Every running
\* row ends as cut by the restart.
WithRow(sl) ==
  {r \in Runs : rowOf[r].trig = "scheduled" /\ rowOf[r].slot = sl}
\* The job past the slot it names, after that slot's row.
PastRow(j) ==
  LET row == rowOf[CHOOSE r \in WithRow(j.next) : TRUE]
  IN IF row.st = "skipped"
     THEN [j EXCEPT !.next = NextSlot(j,
             IF j.last = Null THEN Created ELSE j.last, row.at)]
     ELSE FireFields(j, row.at)
\* Past every overdue slot that has its row (each step moves the slot
\* later; there are at most MaxRuns rows).
RECURSIVE PastRows(_, _)
PastRows(j, k) ==
  IF k = 0 \/ j.next = Null \/ j.next > now \/ WithRow(j.next) = {}
  THEN j ELSE PastRows(PastRow(j), k - 1)
Boot ==
  /\ UNCHANGED cover
  /\ ~up
  /\ up' = TRUE
  /\ LET overdue == jd.on /\ Timed /\ jd.next # Null /\ jd.next <= now
         keep == overdue /\ ~Bug("noCatchUp")
         past == IF Bug("noSlotCheck") THEN jd
                 ELSE PastRows(jd, IF Bug("oneSlotCheck") THEN 1 ELSE MaxRuns)
         nx == NextSlot(jd, IF jd.last = Null THEN Created ELSE jd.last, now)
         j2 == IF keep THEN past ELSE [jd EXCEPT !.next = nx]
     IN /\ jm' = j2
        /\ IF j2 # jd THEN SaveJob(j2) ELSE UNCHANGED jd
        \* The catch-up the boot did not keep is a slot gone with no row.
        /\ consumed' = IF overdue /\ ~keep
                       THEN consumed \cup {jd.next} ELSE consumed
        /\ catchUp' = (keep /\ j2.next # Null /\ j2.next <= now)
  /\ rowOf' = [r \in Runs |-> IF rowOf[r].st = "running"
                               THEN [rowOf[r] EXCEPT !.st = "cut"]
                               ELSE rowOf[r]]
  /\ phase' = [r \in Runs |-> IF phase[r] \in {"check", "await", "running"}
                               THEN "done" ELSE phase[r]]
  /\ UNCHANGED <<now, nRuns, trig, slotOf, pending, makerOk, noPack,
                 badStart, lateBad, caught, waitOver, refusedSeen,
                 firedAt, waitBroken, lastFire, tooSoon, onAt, onCaught, notices,
                 noticeVars, steps, restarts>>

Next ==
  \/ Retry
  \/ Realign \/ Flip
  \/ Tick \/ TickFire \/ Trigger \/ Change \/ Advance \/ Crash \/ Boot
  \/ \E r \in Runs : MemberCheck(r) \/ LateStart(r) \/ End(r)

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties (README "What it proves").

\* A slot gets at most one scheduled row, also across restarts.
OneRunPerSlot ==
  \A s \in Times :
    Cardinality({r \in Runs : rowOf[r].trig = "scheduled" /\ rowOf[r].slot = s})
      <= 1

\* Two scheduled fires are a period apart: a reset or a restart never
\* gives a burst.
Spaced == ~tooSoon

\* Each slot tick moved past has a row (run, refused or skipped), unless
\* its fire is still to come in the same step.
NoSlotLost ==
  \A s \in consumed :
    \/ pending = s
    \/ \E r \in Runs : rowOf[r].slot = s /\ rowOf[r].trig = "scheduled"

\* A run starts (session, command, or the send to the target) only while
\* the maker's limits and the owner's pack allow it at that moment.
MakerLimitsAtStart == ~badStart /\ ~lateBad

\* A job turned on runs first at a slot after the turn-on: the slots that
\* passed while it was off get no row (a run or a skip).
NoCatchUpAfterOn == ~onCaught

\* No scheduled run starts while a usage-limit wait holds: the member's own,
\* or, on the fallback, the office's.
WaitHolds == ~waitBroken

\* After a tick, a job shows its true next slot: at or after the reset that
\* holds it, and no later than the first slot after now when nothing holds it
\* (the fallback lifted the wait, or a change of the model ended it).
WaitShown ==
  Idle /\ Timed /\ jm.on /\ jm.next # Null /\ Aligned =>
    IF Past(Held(jm)) THEN jm.next <= NextAfter(Anchor(jm), now)
    ELSE jm.next >= Held(jm)

\* A failed unattended run that starts a streak of real ends tells someone,
\* once; no other run does, and no run is told twice. While the disk refuses
\* the end or the notice, it waits, and a tick with a disk that works leaves
\* nothing waiting.
NoticeRule ==
  /\ ~noticeBad /\ ~stuck
  /\ \A r \in due : notices[r] = 1 \/ r = unsent \/ r \in Waiting(Book)

\* While the server is up, a run that ended and whose row says running waits
\* for its save.
EndKept ==
  up => \A r \in Runs : phase[r] \in {"done", "packEnded", "lateRefused"}
                         /\ rowOf[r].st = "running" => r \in Waiting(Book)

\* At most one scheduled session or command in flight.
NoOverlap ==
  Cardinality({r \in Runs : trig[r] = "scheduled" /\ Kind # "target"
                 /\ phase[r] \in {"check", "await", "running"}}) <= 1

\* ---------------------------------------------------------------------------
\* Witnesses: each must be reachable.
W_Ran == ~(\E r \in Runs : rowOf[r].st = "completed" /\ trig[r] = "scheduled")
W_Skipped == ~(\E r \in Runs : rowOf[r].st = "skipped")
W_Refused == ~refusedSeen
W_Notice == ~(\E r \in Runs : notices[r] = 1)
W_LateEnd == "end" \notin late
W_LateNotice == "notice" \notin late
\* A later failure on the shared card dropped the waiting notice of the only
\* unattended failure.
W_CardDrops ==
  ~(restarts = 0 /\ \E r \in Runs :
      /\ rowOf[r].st = "failed" /\ trig[r] \in UNATTENDED
      /\ notices[r] = 0 /\ r # unsent
      /\ \A p \in Runs \ {r} : endSt[p] # "completed"
            /\ ~(endSt[p] = "failed" /\ trig[p] \in UNATTENDED))
W_CatchUp == ~caught
W_Wait == ~(jm.wait # Null)
W_WaitOver == ~waitOver
\* A slot fires on the fallback before the member's own reset.
W_Lifted == ~(pending # 0 /\ jm.wait # Null /\ now < jm.wait)
\* A slot is due when a wait begins: the tick moves it.
W_DueHeld == ~(Idle /\ jm.on /\ jm.next # Null /\ jm.next <= now
               /\ Held(jm) # Null /\ now < Held(jm))
W_Cut == ~(\E r \in Runs : rowOf[r].st = "cut")
W_Webhook == ~(\E r \in Runs : trig[r] = "webhook" /\ phase[r] = "running")
W_LateStart == ~(Split /\ \E r \in Runs : phase[r] = "running")
W_LateRefused == ~(\E r \in Runs : phase[r] = "lateRefused")
W_PackEnds == ~(\E r \in Runs : phase[r] = "packEnded")
\* A turn-on after the job's slot passed, then a scheduled row.
W_OnThenRan ==
  ~(onAt.overdue /\ \E r \in Runs : rowOf[r].trig = "scheduled"
                                     /\ rowOf[r].slot > onAt.at)
\* A boot finds an overdue slot with its row (BOOT_SLOT_CHECK).
W_SlotChecked ==
  ~(~up /\ jd.on /\ jd.next # Null /\ jd.next <= now /\ WithRow(jd.next) # {})

StateBound == TRUE
=============================================================================
