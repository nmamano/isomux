-------------------------------- MODULE Runs --------------------------------
(***************************************************************************)
(* Schedule runs (server/cronjob-manager.ts, server/cron-agent-fire.ts):   *)
(* the slots of one job, its triggers, the checks at a run start, the      *)
(* usage-limit wait, the failure notices and restarts. See                 *)
(* formal/schedules/README.md.                                             *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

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
\* run: an isolated member's session (startMemberRun), an isolated
\* member's command (fireCommandJob), and the send of a job with a target
\* agent (deliverCronjobToAgent).
RECHECK_AFTER_AWAIT == {"memberSession", "memberCommand", "target"}
\* The failure notice: due at the first unattended failure in a row, then
\* after every NOTICE_EVERY more (cronjob-failure-notice.ts noticeDue).
NOTICE_EVERY == 5
\* The triggers that count in a failure streak (unattended).
UNATTENDED == {"scheduled", "webhook"}
\* Turning the job on (updateCronjob) moves it to its first slot after now,
\* from its last fire: "afterNow". The slots that passed while it was off
\* get no run.
TURN_ON_NEXT == "afterNow"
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
ASSUME Kind \in {"session", "command", "target"} /\ Host \in {"office", "member"}

\* Where the check and the start of a run are apart (an await between).
Split == \/ Host = "member" /\ Kind \in {"session", "command"}
         \/ Kind = "target"
SplitSite ==
  IF Kind = "target" THEN "target"
  ELSE IF Kind = "session" THEN "memberSession" ELSE "memberCommand"
ASSUME Split => SplitSite \in RECHECK_AFTER_AWAIT

\* A pack of the owner stops a job that runs in a folder (packRefusal); a
\* job with a target agent runs in none.
PackApplies == Kind # "target"

Null == 0
Runs == 1..MaxRuns
Times == 1..(MaxTime + Period)
Statuses == {"none", "running", "completed", "failed", "skipped", "cut"}

VARIABLES
    now, up,
    jm,         \* the job in memory: [on, next, last, wait]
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
    noticeBad,  \* a notice went to a run that is not owed one, or twice
    noticeOwed, \* a failed run owed a notice got none
    steps, restarts

vars == <<now, up, jm, jd, rowOf, nRuns, phase, trig, slotOf, pending,
          makerOk, noPack, badStart, lateBad, catchUp, caught,
          waitOver, refusedSeen, consumed, firedAt, waitBroken, lastFire,
          tooSoon, onAt, onCaught, notices, noticeBad, noticeOwed, steps, restarts>>

NoRow == [st |-> "none", trig |-> "none", slot |-> 0, at |-> 0]

\* nextScheduledFire for an interval: the first anchor + k * Period after t.
NextAfter(anchor, t) ==
  IF ~Timed THEN Null
  ELSE IF t < anchor THEN anchor + Period
  ELSE anchor + ((t - anchor) \div Period + 1) * Period
\* nextSlot: and not before the usage-limit wait.
NextSlot(job, anchor, t) ==
  LET slot == NextAfter(anchor, t)
      w == job.wait
  IN IF slot = Null \/ w = Null \/ w <= t \/ Bug("ignoreWait") THEN slot
     ELSE LET after == NextAfter(anchor, w - 1)
          IN IF after > slot THEN after ELSE slot

Created == 1
Init ==
  /\ now = 1
  /\ up = TRUE
  /\ jm = [on |-> TRUE, next |-> NextAfter(Created, Created), last |-> Null,
           wait |-> Null]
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
  /\ noticeBad = FALSE
  /\ noticeOwed = FALSE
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
\* The failure notice at a run's end (afterRunEnd): the streak counts the
\* unattended failed rows, newest first, back to a completed one; running,
\* skipped, manual and restart-cut rows neither count nor end it.
Counts(row) == row.st = "failed" /\ row.trig \in UNATTENDED
StreakAt(rows, r) ==
  LET newer(q) == {p \in Runs : p >= q}
      stop == {p \in Runs : rows[p].st = "completed"}
      from == IF stop = {} THEN 1
              ELSE (CHOOSE p \in stop : \A p2 \in stop : p2 <= p) + 1
  IN Cardinality({p \in Runs : p >= from /\ Counts(rows[p])})
NoticeDue(k) ==
  IF Bug("noticeEveryFailure") THEN k >= 1
  ELSE IF Bug("noFirstNotice") THEN k >= 2 /\ (k - 1) % NOTICE_EVERY = 0
  ELSE k >= 1 /\ (k - 1) % NOTICE_EVERY = 0

\* The end of run r with status st, in phase ph. A row that is not on disk
\* takes no update, and then no notice and no wait follow (transitionRun
\* gives null).
EndRunAs(r, st, limitAt, ph) ==
  LET has == rowOf[r].st = "running"
      newRow == [rowOf[r] EXCEPT !.st = st]
      rows2 == [rowOf EXCEPT ![r] = newRow]
      k == StreakAt(rows2, r)
      owed == has /\ st = "failed" /\ trig[r] \in UNATTENDED /\ k = 1
      gets == has /\ st = "failed" /\ trig[r] \in UNATTENDED /\ NoticeDue(k)
  IN
  /\ phase' = [phase EXCEPT ![r] = ph]
  /\ IF has
     THEN \/ rowOf' = rows2
          \/ Limit("saveFail") /\ UNCHANGED rowOf
     ELSE UNCHANGED rowOf
  /\ notices' = [notices EXCEPT ![r] = @ + (IF gets THEN 1 ELSE 0)]
  /\ noticeBad' = (noticeBad \/ (gets /\ (k - 1) % NOTICE_EVERY # 0)
                   \/ (gets /\ notices[r] > 0))
  /\ noticeOwed' = (noticeOwed \/ (owed /\ ~gets))
  \* waitForLimitReset (a limit stop of a session that had a row).
  /\ IF has /\ limitAt # Null /\ Timed
     THEN LET j1 == [jm EXCEPT !.wait = IF @ > limitAt THEN @ ELSE limitAt]
              nx == NextSlot(j1, IF jm.last = Null THEN Created ELSE jm.last,
                             now)
              j2 == IF ~Bug("noRaise") /\ nx # Null /\ (jm.next = Null \/ nx > jm.next)
                    THEN [j1 EXCEPT !.next = nx] ELSE j1
          IN /\ jm' = j2 /\ SaveJob(j2)
     ELSE UNCHANGED <<jm, jd>>

\* The end of run r in the phase "done".
EndRun(r, st, limitAt) == EndRunAs(r, st, limitAt, "done")

\* ---------------------------------------------------------------------------
\* fire() sets refusedSeen only in its refused branch.
\* fire(): the row, then the checks and the start. The office host checks
\* and starts in one synchronous step; the split paths record the run and
\* start after an await.
FireAs(tg, sl, w) ==
  /\ Free
  /\ nRuns' = New
  /\ trig' = [trig EXCEPT ![New] = tg]
  /\ slotOf' = [slotOf EXCEPT ![New] = sl]
  /\ IF Host = "member" /\ Kind # "target"
     THEN \* The row first; the check through the member's host after an await.
          /\ Row(w, New, "running", tg, sl)
          /\ phase' = [phase EXCEPT ![New] = "check"]
          /\ UNCHANGED <<badStart, notices, noticeBad, noticeOwed, refusedSeen>>
     ELSE IF ChecksPass \/ Bug("noCheck")
     THEN /\ Row(w, New, "running", tg, sl)
          /\ IF Split
             THEN phase' = [phase EXCEPT ![New] = "await"]
                  /\ UNCHANGED badStart
             ELSE phase' = [phase EXCEPT ![New] = "running"] /\ Start(New)
          /\ UNCHANGED <<notices, noticeBad, noticeOwed, refusedSeen>>
     ELSE \* Refused: the row is written ended failed, and afterRunEnd runs.
          /\ IF w
             THEN /\ rowOf' = [rowOf EXCEPT ![New] = RowRec("failed", tg, sl)]
                  /\ LET k == StreakAt(rowOf', New)
                         gets == tg \in UNATTENDED /\ NoticeDue(k)
                     IN /\ notices' = [notices EXCEPT ![New] = IF gets THEN 1 ELSE 0]
                        /\ noticeOwed' = (noticeOwed \/ (tg \in UNATTENDED /\ k = 1 /\ ~gets))
                        /\ noticeBad' = (noticeBad \/ (gets /\ (k - 1) % NOTICE_EVERY # 0))
             ELSE UNCHANGED <<rowOf, notices, noticeBad, noticeOwed>>
          /\ phase' = [phase EXCEPT ![New] = "done"]
          /\ refusedSeen' = TRUE
          /\ UNCHANGED badStart

\* fire() with its row written; with a failed write only in the rowNotThrown
\* mutant (the code throws, and the caller starts nothing).
Fire(tg, sl) ==
  \/ FireAs(tg, sl, TRUE)
  \/ Limit("saveFail") /\ Bug("rowNotThrown") /\ FireAs(tg, sl, FALSE)

\* The row write throws (ROW_SAVE): nothing of the run exists.
FireThrows == Limit("saveFail") /\ ~Bug("rowNotThrown")

\* The job after a scheduled fire now (the tick's fields): the last fire,
\* the end of a wait it held back, the next slot; saved.
FireFields(j, t) ==
  LET j1 == [j EXCEPT !.last = t,
               !.wait = IF @ # Null /\ t >= @ THEN Null ELSE @]
  IN [j1 EXCEPT !.next = NextSlot(j1, t, t)]
Commit == jm' = FireFields(jm, now) /\ SaveJob(FireFields(jm, now))

\* The record of a scheduled fire of slot sl now, for the properties.
Fired(sl) ==
  /\ caught' = (caught \/ catchUp)
  /\ catchUp' = FALSE
  /\ waitOver' = (waitOver \/ (jm.wait # Null /\ now >= jm.wait))
  /\ consumed' = consumed \cup {sl}
  /\ firedAt' = [firedAt EXCEPT ![now] = @ + 1]
  /\ waitBroken' = (waitBroken \/ (jm.wait # Null /\ now < jm.wait))
  /\ tooSoon' = (tooSoon \/ (lastFire # 0 /\ now - lastFire < Period))
  /\ lastFire' = now

\* The member's check, after the first await (startMemberRun; for a
\* command, inside fireCommandJob's async part).
MemberCheck(r) ==
  /\ up /\ pending = 0
  /\ phase[r] = "check"
  /\ IF ChecksPass
     THEN /\ phase' = [phase EXCEPT ![r] = "await"]
          /\ UNCHANGED <<rowOf, notices, noticeBad, noticeOwed, jm, jd>>
     ELSE EndRun(r, "failed", Null)
  /\ UNCHANGED <<now, up, nRuns, trig, slotOf, pending, makerOk, noPack,
                 badStart, lateBad, catchUp, caught, waitOver,
                 refusedSeen, consumed, firedAt, waitBroken, lastFire, tooSoon, onAt, onCaught,
                 steps, restarts>>

\* The start after the last await: the checks again, in the start's own
\* step; a refusal ends the run failed.
LateStart(r) ==
  /\ up /\ pending = 0
  /\ phase[r] = "await"
  /\ IF ~Bug("noRecheck") /\ ~ChecksPass
     THEN /\ EndRunAs(r, "failed", Null, "lateRefused")
          /\ UNCHANGED lateBad
     ELSE /\ phase' = [phase EXCEPT ![r] = "running"]
          /\ lateBad' = (lateBad \/ ~ChecksPass)
          /\ UNCHANGED <<rowOf, notices, noticeBad, noticeOwed, jm, jd>>
  /\ UNCHANGED <<now, up, nRuns, trig, slotOf, pending, makerOk, noPack,
                 badStart, catchUp, caught, waitOver, refusedSeen,
                 consumed, firedAt, waitBroken, lastFire, tooSoon, onAt, onCaught, steps,
                 restarts>>

\* A run ends: completed, failed, timed out (failed here), or stopped by a
\* usage limit that resets at a later time.
End(r) ==
  /\ up /\ pending = 0
  /\ phase[r] = "running"
  /\ \/ EndRun(r, "completed", Null)
     \/ EndRun(r, "failed", Null)
     \/ /\ Kind = "session" /\ Fam("wait")
        /\ \E at \in (now + 1)..(now + Period) : EndRun(r, "failed", at)
  /\ UNCHANGED <<now, up, nRuns, trig, slotOf, pending, makerOk, noPack,
                 badStart, lateBad, catchUp, caught, waitOver,
                 refusedSeen, consumed, firedAt, waitBroken, lastFire, tooSoon, onAt, onCaught,
                 steps, restarts>>

\* ---------------------------------------------------------------------------
\* tick(): a due slot of a job that is on. A skip writes its row and moves
\* the job past the slot in one step; a fire is TickFire, in the same
\* synchronous block (pending names its slot). A row write that throws
\* (FireThrows) changes nothing: the slot stays for the next tick.
Tick ==
  /\ Idle
  /\ Timed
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
                 refusedSeen, notices, noticeBad, noticeOwed, steps, restarts,
                 onAt>>

\* The fire of the slot `pending`: fire() writes the row, then commit
\* (FireSlot.commit) moves the job past the slot and saves it, then the run
\* starts; only a crash comes between the row and the commit (the boot slot
\* check then finds the row). A row write that throws starts nothing and
\* leaves the slot.
TickFire ==
  /\ up /\ pending # 0
  /\ pending' = 0
  /\ IF Bug("saveThenRow")
     THEN /\ \/ Fire("scheduled", pending)
             \/ FireThrows /\ UNCHANGED <<nRuns, trig, slotOf, rowOf, phase,
                                          badStart, notices, noticeBad,
                                          noticeOwed, refusedSeen>>
          /\ UNCHANGED <<jm, jd, catchUp, caught, waitOver, consumed, firedAt,
                         waitBroken, lastFire, tooSoon, up, restarts>>
     ELSE \/ /\ Fire("scheduled", pending)
             /\ Commit
             /\ Fired(pending)
             /\ UNCHANGED <<up, restarts>>
          \/ /\ FireThrows
             /\ UNCHANGED <<nRuns, trig, slotOf, rowOf, phase, badStart,
                            notices, noticeBad, noticeOwed, refusedSeen, jm,
                            jd, catchUp, caught, waitOver, consumed, firedAt,
                            waitBroken, lastFire, tooSoon, up, restarts>>
          \/ /\ Limit("crash")
             \* The row is written; a crash comes before the commit.
             /\ restarts < MaxRestarts
             /\ FireAs("scheduled", pending, TRUE)
             /\ Fired(pending)
             /\ up' = FALSE
             /\ restarts' = restarts + 1
             /\ UNCHANGED <<jm, jd>>
  /\ UNCHANGED <<now, makerOk, noPack, lateBad, steps, onAt, onCaught>>

\* Run now (a member) and a webhook delivery: no on check, no skip.
Trigger ==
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
\* ends its session and preparing runs (turnOffSchedulesAbovePack); a pack
\* removal; a member's change of the schedule or turning the job off and on
\* (updateCronjob).
\* endJobRuns ends the job's session runs and an isolated member's runs
\* that prepare their start; a command and a send end by themselves. Their
\* failure notices are left out (README "Out").
Ended(r) == Kind = "session" /\ phase[r] \in {"check", "await", "running"}
Change ==
  /\ Idle
  /\ steps < MaxSteps
  /\ steps' = steps + 1
  /\ \/ /\ Fam("maker") /\ makerOk' = ~makerOk
        /\ UNCHANGED <<noPack, jm, jd, rowOf, phase, notices, noticeBad, noticeOwed>>
     \/ /\ Fam("pack") /\ noPack /\ noPack' = FALSE
        /\ PackApplies
        \* turnOffCronjob: the runs end first, then the job is off.
        /\ phase' = [r \in Runs |-> IF Ended(r) THEN "packEnded" ELSE phase[r]]
        /\ rowOf' = [r \in Runs |-> IF Ended(r) /\ rowOf[r].st = "running"
                                     THEN [rowOf[r] EXCEPT !.st = "failed"]
                                     ELSE rowOf[r]]
        /\ UNCHANGED <<notices, noticeBad, noticeOwed>>
        /\ LET j2 == [jm EXCEPT !.on = FALSE] IN jm' = j2 /\ SaveJob(j2)
        /\ UNCHANGED makerOk
     \/ /\ Fam("pack") /\ ~noPack /\ noPack' = TRUE
        /\ UNCHANGED <<makerOk, jm, jd, rowOf, phase, notices, noticeBad, noticeOwed>>
     \/ /\ Fam("edit")
        \* A change of the schedule: the wait ends, the next slot from the
        \* last fire.
        /\ LET j2 == [jm EXCEPT !.wait = Null,
                         !.next = NextAfter(IF jm.last = Null THEN Created
                                            ELSE jm.last, now)]
           IN jm' = j2 /\ SaveJob(j2)
        /\ UNCHANGED <<makerOk, noPack, rowOf, phase, notices, noticeBad, noticeOwed>>
     \/ /\ Fam("edit")
        /\ LET j2 == IF ~jm.on
                     THEN \* Turned on: a wait ends, with the first slot
                          \* after now (TURN_ON_NEXT). The turnOnKeepsSlot
                          \* mutant keeps the slot when there is no wait.
                          IF jm.wait = Null /\ Bug("turnOnKeepsSlot")
                          THEN [jm EXCEPT !.on = TRUE]
                          ELSE [jm EXCEPT !.on = TRUE, !.wait = Null,
                                  !.next = NextAfter(IF jm.last = Null THEN Created
                                                     ELSE jm.last, now)]
                     ELSE [jm EXCEPT !.on = FALSE]
           IN jm' = j2 /\ SaveJob(j2)
        /\ UNCHANGED <<makerOk, noPack, rowOf, phase, notices, noticeBad, noticeOwed>>
  /\ UNCHANGED <<now, up, nRuns, trig, slotOf, pending, badStart, lateBad,
                 catchUp, caught, waitOver, refusedSeen, consumed,
                 firedAt, waitBroken, lastFire, tooSoon, onCaught, restarts>>
  /\ onAt' = IF ~jm.on /\ jm'.on
             THEN [at |-> now, overdue |-> (jm.next # Null /\ jm.next <= now)]
             ELSE onAt

\* The clock: between ticks (a tick runs every minute, a step is longer),
\* and while the server is down.
Advance ==
  /\ \/ ~up
     \/ Idle /\ ~(Timed /\ jm.on /\ jm.next # Null /\ now >= jm.next
                  /\ Free)
  /\ now < MaxTime
  /\ now' = now + 1
  /\ UNCHANGED <<up, jm, jd, rowOf, nRuns, phase, trig, slotOf, pending,
                 makerOk, noPack, badStart, lateBad, catchUp, caught,
                 waitOver, refusedSeen, consumed, firedAt, waitBroken,
                 lastFire, tooSoon, onAt, onCaught, notices, noticeBad, noticeOwed, steps,
                 restarts>>

\* A restart: with "crash" at any step, else between steps.
Crash ==
  /\ up
  /\ Limit("crash") \/ Idle
  /\ restarts < MaxRestarts
  /\ restarts' = restarts + 1
  /\ up' = FALSE
  /\ pending' = 0
  /\ UNCHANGED <<now, jm, jd, rowOf, nRuns, phase, trig, slotOf, makerOk,
                 noPack, badStart, lateBad, catchUp, caught, waitOver,
                 refusedSeen, consumed, firedAt, waitBroken, lastFire,
                 tooSoon, onAt, onCaught, notices, noticeBad, noticeOwed, steps>>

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
                 noticeBad, noticeOwed, steps, restarts>>

Next ==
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

\* No scheduled run starts while the usage-limit wait holds.
WaitHolds == ~waitBroken

\* A failed unattended run that starts a streak tells someone, once; no
\* other run does, and no run is told twice.
NoticeRule == ~noticeBad /\ ~noticeOwed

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
W_CatchUp == ~caught
W_Wait == ~(jm.wait # Null)
W_WaitOver == ~waitOver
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
