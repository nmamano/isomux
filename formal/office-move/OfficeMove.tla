----------------------------- MODULE OfficeMove -----------------------------
(* Moving an office to another machine: the old office, the new office and   *)
(* the requests between them. See README.md for the grain and what is left   *)
(* out. `Off` names the rules that a check leaves out.                       *)
EXTENDS Naturals, FiniteSets

CONSTANTS Off, MaxPair, MaxData, MaxCrash, MaxLost, MaxWriteFail, MaxAct, MaxSteps

On(r) == r \notin Off

VARIABLES
  o,    \* the old office: disk, process, memory
  n,    \* the new office: disk (d), memory (m), process
  net,  \* requests on their way; `live`: the client still waits
  g     \* budgets and history

vars == <<o, n, net, g>>

\* BEGIN CONFORMANCE
\* The states of the old office ("none": no state file).
OLD_STATES == {"none", "code", "paired", "move", "moved"}
\* The states a restart serves with the move page.
MOVE_BOOT_STATES == {"move", "moved"}
\* The states that end by themselves.
EXPIRING_STATES == {"code", "paired"}
\* The states in which each step of the old office takes effect.
MINT_STATES == {"none", "code"}
LOCK_STATES == {"paired"}
DONE_STATES == {"move"}
OWNER_CANCEL_STATES == {"code", "paired"}
CODE_CANCEL_STATES == {"move", "moved"}
\* Of these, the ones that need confirmMoved.
CONFIRM_STATES == {"moved"}
\* The states a lockdown ends. MOVED is not here: see the rule movedStays.
LOCKDOWN_ENDS == {"code", "paired", "move"}
\* What an answer to `done` is called on the wire.
DONE_ANSWERS == {<<"unserved", "manifest_not_served">>,
  <<"refused", "not_locked">>, <<"gone", "move_session_invalid">>}
\* Each phase of the new office, and the phase a boot leaves it in.
BOOT_PHASES == {<<"preflight", "failed">>, <<"confirm", "confirm">>,
  <<"locking", "failed">>, <<"waiting", "failed">>, <<"manifest", "failed">>,
  <<"pulling", "failed">>, <<"checking", "failed">>, <<"staged", "staged">>,
  <<"incomplete", "incomplete">>, <<"finishing", "staged">>,
  <<"swapping", "swapping">>, <<"failed", "failed">>}
\* The phases in which the new office refuses a cancel.
NO_CANCEL_PHASES == {"finishing", "swapping"}
\* The writes of the cancel by code, of finish and of the end of the swap.
CANCEL_STEPS == <<"record", "state">>
FINISH_STEPS == <<"finishing", "done", "swapfile", "swapping">>
SWAP_END == <<"state", "delete swap.json">>
\* END CONFORMANCE

\* The actions below take these steps in this order. TLC stops here when an
\* order in the block changes, until the actions follow it.
ASSUME /\ CANCEL_STEPS = <<"record", "state">>                          \* CancelCode, CancelEnds
       /\ FINISH_STEPS = <<"finishing", "done", "swapfile", "swapping">> \* Finish .. WriteSwapping
       /\ SWAP_END = <<"state", "delete swap.json">>                    \* Swap: one step

\* The phases with a job: a boot that finds one has lost it. The model's
\* `pulling` is the code's manifest, pulling and checking; preflight is a part
\* of confirm.
JobPhases ==
  {IF p[1] \in {"manifest", "checking"} THEN "pulling" ELSE p[1] :
     p \in {q \in BOOT_PHASES : q[2] = "failed"}} \ {"preflight", "failed"}

NoPairing == [ph |-> "none", pair |-> 0, lk |-> "no", err |-> "none", mid |-> 0]
NoStage == [there |-> FALSE, ver |-> 0, miss |-> FALSE, torn |-> FALSE]
Pairs == 1..MaxPair
ManifestMax == 4

Init ==
  /\ o = [st |-> "none", pair |-> 0, sess |-> FALSE, rec |-> FALSE,
          lockd |-> FALSE, proc |-> "normal", run |-> 0, served |-> 0,
          data |-> 0, apps |-> TRUE, en |-> TRUE]
  /\ n = [m |-> NoPairing, d |-> NoPairing, stage |-> NoStage, swap |-> FALSE,
          home |-> [st |-> "fresh", ver |-> 0, miss |-> FALSE, torn |-> FALSE, whole |-> TRUE],
          lockd |-> FALSE, proc |-> "normal", wait |-> "none", ans |-> "none", pc |-> "none",
          taint |-> FALSE]
  /\ net = {}
  /\ g = [crash |-> 0, lost |-> 0, wf |-> 0, act |-> 0, mids |-> 0,
          calm |-> FALSE, goal |-> "none", must |-> FALSE, steps |-> 0,
          opened |-> FALSE, told |-> [p \in Pairs |-> "no"], locked |-> {},
          doneVer |-> 0, lockO |-> FALSE, lockN |-> FALSE, cancelled |-> FALSE]

(* ---- the owner after Calm: only steps that the page offers ------------- *)
NewIdle == n.proc = "normal" /\ n.wait = "none" /\ n.pc = "none"

\* The owner's next step on the new office, "wait" while something runs, or
\* "old" when nothing is left to do there.
Policy ==
  IF n.proc # "normal" \/ n.wait # "none" \/ n.pc # "none" THEN "wait"
  ELSE IF n.home.st = "moved" THEN "stop"
  ELSE CASE n.m.ph = "none" -> "old"
    [] n.m.ph \in {"waiting", "pulling"} -> IF g.goal = "back" THEN "cancel" ELSE "wait"
    [] n.m.ph = "locking" -> "cancel"
    [] n.m.ph \in {"finishing", "swapping"} -> "stop"
    [] n.m.ph = "failedN" -> "cancel"
    [] g.goal = "back" -> "cancel"
    [] n.m.ph = "failedR" -> "retry"
    [] n.m.ph = "confirm" -> IF n.m.err = "gone" THEN "cancel" ELSE "lock"
    [] n.m.ph \in {"staged", "incomplete"} ->
         IF n.m.err = "stale" /\ On("pullAgain") THEN "pullAgain" ELSE "finish"
    [] OTHER -> "stop"

May(a) == ~g.calm \/ Policy = a
\* History after an owner step. It stops one over the limit: a check without
\* FewSteps must end too.
Step == [g EXCEPT !.steps = IF g.calm /\ @ <= MaxSteps THEN @ + 1 ELSE @]
Tell(h, m) == IF m.pair = 0 THEN h ELSE [h EXCEPT !.told[m.pair] = m.lk]

\* `must`: a ready copy whose old office knows it, or a swap that waits for a
\* boot, also behind a lock (the lock leaves the phase none).
Calm(goal) ==
  /\ ~g.calm
  /\ g' = [g EXCEPT !.calm = TRUE, !.goal = goal,
       !.must = /\ goal = "finish"
                /\ \/ /\ n.d.ph \in {"staged", "incomplete", "finishing"}
                      /\ o.st \in {"move", "moved"} /\ o.pair = n.d.pair /\ o.sess
                      /\ ~o.rec /\ ~o.lockd /\ ~n.lockd
                   \/ n.swap /\ n.proc # "normal" /\ n.d.ph \in {"finishing", "swapping", "none"}]
  /\ UNCHANGED <<o, n, net>>

(* ---- the old office ----------------------------------------------------- *)
\* code: server/office-move.ts mintMoveCode
Mint ==
  /\ ~g.calm /\ o.proc = "normal" /\ o.st \in MINT_STATES /\ o.pair < MaxPair
  /\ o' = [o EXCEPT !.st = "code", !.pair = @ + 1, !.sess = FALSE]
  /\ UNCHANGED <<n, net, g>>

\* Expiry, the owner's cancel, or the end of the owner who began it.
\* code: server/office-move.ts readMoveState, cancelMove, cancelMoveOf
EndPairing ==
  /\ ~g.calm /\ o.proc = "normal" /\ o.st \in EXPIRING_STATES \cup OWNER_CANCEL_STATES
  /\ o' = [o EXCEPT !.st = "none", !.sess = FALSE, !.run = 0, !.served = 0]
  /\ UNCHANGED <<n, net, g>>

\* What runs on the old machine writes: the office, or its apps alone.
OldWrite ==
  /\ ~g.calm /\ o.data < MaxData
  /\ o.proc = "normal" \/ o.apps \/ "stopEnds" \in Off
  /\ o' = [o EXCEPT !.data = @ + 1]
  /\ UNCHANGED <<n, net, g>>

\* code: server/office-move-routes.ts moveStopStep
OldStop ==
  /\ o.proc = "stopping"
  /\ o' = [o EXCEPT !.proc = "down", !.apps = FALSE,
           !.en = IF On("appsOff") THEN FALSE ELSE @]
  /\ UNCHANGED <<n, net, g>>

\* code: server/office-move.ts moveBootMode; server/move-locked-office.ts startMoveLockedOffice
OldBoot ==
  /\ o.proc = "down"
  /\ LET up == [o EXCEPT !.run = 0,
                         !.served = IF "keepServed" \in Off THEN @ ELSE 0]
         ends == o.st \in LOCKDOWN_ENDS \/ "movedStays" \in Off
     IN o' = IF o.lockd
             THEN IF "lockEndsMove" \in Off THEN [up EXCEPT !.proc = "lockdown", !.apps = FALSE, !.en = FALSE]
                  ELSE [up EXCEPT !.proc = "lockdown", !.apps = FALSE, !.en = FALSE,
                                  !.sess = FALSE, !.st = IF ends THEN "none" ELSE @]
             ELSE IF o.rec /\ On("recordWins")
             THEN [up EXCEPT !.proc = "normal", !.st = "none", !.sess = FALSE,
                             !.rec = FALSE, !.apps = TRUE, !.en = TRUE]
             ELSE IF o.st \in MOVE_BOOT_STATES
             THEN [up EXCEPT !.proc = "movelocked", !.apps = FALSE,
                             !.en = IF On("appsOff") THEN FALSE ELSE @]
             ELSE [up EXCEPT !.proc = "normal", !.apps = TRUE, !.en = TRUE]
  /\ UNCHANGED <<n, net, g>>

\* The process ends (apps go on), or the machine restarts (what is enabled starts).
OldCrash(machine) ==
  /\ ~g.calm /\ g.crash < MaxCrash /\ (o.proc # "down" \/ machine)
  /\ o' = [o EXCEPT !.proc = "down", !.apps = IF machine THEN o.en ELSE @]
  /\ g' = [g EXCEPT !.crash = @ + 1]
  /\ UNCHANGED <<n, net>>

\* The cancel by code writes the record, then deletes the state.
\* code: server/office-move.ts cancelMoveByCode
CancelCode ==
  /\ o.proc = "movelocked" /\ o.st \in CODE_CANCEL_STATES /\ ~o.rec
  /\ May("old")
  /\ o' = [o EXCEPT !.rec = TRUE, !.proc = "cancelling"]
  /\ g' = [Step EXCEPT !.opened = @ \/ (o.st \in CONFIRM_STATES /\ On("confirmMoved"))]
  /\ UNCHANGED <<n, net>>

CancelEnds ==
  /\ o.proc = "cancelling"
  /\ o' = [o EXCEPT !.st = "none", !.sess = FALSE, !.proc = "down"]
  /\ UNCHANGED <<n, net, g>>

\* code: server/locked-office.ts applyLockEffects (the effects are at the locked boot)
LockOld ==
  /\ ~g.calm /\ g.act < MaxAct /\ ~o.lockd
  /\ o' = [o EXCEPT !.lockd = TRUE, !.proc = "down"]
  /\ g' = [g EXCEPT !.act = @ + 1, !.lockO = TRUE]
  /\ UNCHANGED <<n, net>>

UnlockOld ==
  /\ o.proc = "lockdown"
  /\ o' = [o EXCEPT !.lockd = FALSE, !.proc = "down"]
  /\ g' = [g EXCEPT !.lockO = FALSE]
  /\ UNCHANGED <<n, net>>

\* A person puts a backup in place by hand. The move's files are not in it.
RestoreOld ==
  /\ ~g.calm /\ g.act < MaxAct /\ o.st # "none"
  /\ o' = [o EXCEPT !.st = "none", !.sess = FALSE, !.rec = FALSE, !.lockd = FALSE,
                    !.proc = "down"]
  /\ g' = [g EXCEPT !.act = @ + 1, !.lockO = FALSE,
                    !.opened = @ \/ o.st = "moved"]
  /\ UNCHANGED <<n, net>>

(* ---- requests ----------------------------------------------------------- *)
\* The old office's answer: as it is, lost, or replaced by a proxy's error.
Answer(r, a, h) ==
  /\ net' = net \ {r}
  /\ IF ~r.live THEN n' = n /\ g' = h
     ELSE \/ n' = [n EXCEPT !.ans = a] /\ g' = h
          \/ /\ ~g.calm /\ g.lost < MaxLost
             /\ \E bad \in {"noans", "page"} : n' = [n EXCEPT !.ans = bad]
             /\ g' = [h EXCEPT !.lost = @ + 1]

Knows(r) == o.sess /\ o.pair = r.pair

\* code: server/office-move-routes.ts lock; server/office-move.ts markMoveLocked
HandleLock ==
  \E r \in net :
    /\ r.k = "lock" /\ o.proc \notin {"down", "cancelling"}
    /\ IF o.proc # "normal" THEN o' = o /\ Answer(r, "page", g)
       ELSE IF ~Knows(r) \/ o.st \notin LOCK_STATES THEN o' = o /\ Answer(r, "gone", g)
       ELSE \/ /\ o' = [o EXCEPT !.st = "move", !.proc = "stopping", !.run = 0, !.served = 0]
               /\ Answer(r, "ok", [g EXCEPT !.locked = @ \cup {r.pair}])
            \/ ~g.calm /\ o' = o /\ Answer(r, "refused", g)

\* code: server/move-locked-office.ts done; server/office-move.ts markMoveDone
HandleDone ==
  \E r \in net :
    /\ r.k = "done" /\ o.proc \notin {"down", "cancelling"}
    /\ IF o.proc \in {"stopping", "lockdown"} THEN o' = o /\ Answer(r, "page", g)
       ELSE IF ~Knows(r) THEN o' = o /\ Answer(r, "gone", g)
       ELSE IF o.st \in DONE_STATES /\ o.proc = "movelocked" /\ o.served = r.mid
       THEN /\ o' = [o EXCEPT !.st = "moved"]
            /\ Answer(r, "ok", [g EXCEPT !.doneVer = o.data])
       ELSE o' = o /\ Answer(r, IF o.st = "move" THEN "unserved" ELSE "refused", g)

\* The client gives up. The request may still arrive, later.
Timeout ==
  /\ ~g.calm /\ n.wait # "none" /\ n.ans = "none" /\ g.lost < MaxLost
  /\ n' = [n EXCEPT !.ans = "noans"]
  /\ net' = {[r EXCEPT !.live = FALSE] : r \in net}
  /\ g' = [g EXCEPT !.lost = @ + 1]
  /\ UNCHANGED o

Vanish ==
  \E r \in net : ~r.live /\ net' = net \ {r} /\ UNCHANGED <<o, n, g>>

\* GET /api/move/status, a read, in one step.
OldSays(p) ==
  IF o.proc \in {"down", "cancelling", "stopping", "lockdown"} THEN "noans"
  ELSE IF o.sess /\ o.pair = p THEN o.st ELSE "gone"

(* ---- the new office ----------------------------------------------------- *)
Send(k, p, mid) == net' = net \cup {[k |-> k, pair |-> p, mid |-> mid, live |-> TRUE]}
Both(m) == [n EXCEPT !.m = m, !.d = m]

\* A write of the state file that fails: the request ends with an error.
\* code: server/office-move-in.ts writeState
WriteFails(m) ==
  /\ ~g.calm /\ g.wf < MaxWriteFail
  /\ n' = [n EXCEPT !.m = IF On("diskFirst") THEN @ ELSE m, !.wait = "none",
                    !.ans = "none", !.pc = "none"]
  /\ g' = [g EXCEPT !.wf = @ + 1]
  /\ UNCHANGED <<o, net>>

\* A state that memory takes also when its write fails: an answer that came, a
\* way back, an end, the boot's recovery. The disk keeps the last one.
Lands(x, m, h) ==
  \/ n' = [x EXCEPT !.m = m, !.d = m] /\ g' = h
  \/ /\ ~g.calm /\ h.wf < MaxWriteFail /\ m # n.d
     /\ n' = [x EXCEPT !.m = m] /\ g' = [h EXCEPT !.wf = @ + 1]

\* The code is used once the old office took it. After that, the preflight
\* request or the first write can fail: the pairing stays, for a retry.
\* code: server/office-move-in.ts start; server/office-move.ts redeemMoveCode
Redeem ==
  /\ ~g.calm /\ NewIdle /\ n.m.ph \in {"none", "failedN"} /\ n.home.st = "fresh"
  /\ o.proc = "normal" /\ o.st = "code"
  /\ o' = [o EXCEPT !.st = "paired", !.sess = TRUE]
  /\ \/ /\ n' = Both([NoPairing EXCEPT !.ph = "confirm", !.pair = o.pair])
        /\ g' = [g EXCEPT !.opened = FALSE, !.cancelled = FALSE]
     \/ /\ g.lost < MaxLost /\ n' = n /\ g' = [g EXCEPT !.lost = @ + 1]
     \/ LET m == [NoPairing EXCEPT !.ph = "failedR", !.pair = o.pair]
            h == [g EXCEPT !.opened = FALSE, !.cancelled = FALSE]
        IN \/ g.lost < MaxLost /\ Lands(n, m, [h EXCEPT !.lost = @ + 1])
           \/ g.wf < MaxWriteFail /\ Lands(n, m, [h EXCEPT !.wf = @ + 1])
  /\ UNCHANGED net

\* code: server/office-move-in.ts lock
Lock ==
  /\ NewIdle /\ n.m.ph = "confirm" /\ May("lock")
  /\ (g.calm => OldSays(n.m.pair) # "noans")
  /\ LET m == [n.m EXCEPT !.ph = "locking", !.err = "none",
                          !.lk = IF @ = "no" THEN "asked" ELSE @]
     IN \/ /\ n' = [Both(m) EXCEPT !.wait = "lock"]
           /\ Send("lock", m.pair, 0)
           /\ g' = Tell(Step, m) /\ UNCHANGED o
        \/ WriteFails(m)

LockAnswered ==
  /\ n.proc = "normal" /\ n.wait = "lock" /\ n.ans # "none"
  /\ LET back == [n.m EXCEPT !.ph = "confirm", !.lk = IF @ = "asked" THEN "no" ELSE @]
         unclear == [n.m EXCEPT !.ph = "failedR", !.lk = IF On("unclearLock") THEN "maybe" ELSE "no"]
         m == CASE n.ans = "ok" -> [n.m EXCEPT !.ph = "waiting", !.lk = "yes"]
                [] n.ans = "refused" -> back
                [] n.ans = "gone" -> [back EXCEPT !.err = "gone"]
                [] n.ans = "page" -> IF On("unclearLock") THEN unclear
                                     ELSE [back EXCEPT !.lk = "no"]
                [] n.ans = "noans" -> unclear
     IN Lands([n EXCEPT !.wait = "none", !.ans = "none"], m, Tell(g, m))
  /\ UNCHANGED <<o, net>>

\* code: server/office-move-in.ts retryPull
Retry ==
  /\ NewIdle /\ n.m.ph = "failedR" /\ May("retry")
  /\ LET s == OldSays(n.m.pair)
         m == CASE s = "noans" -> n.m
                [] s = "paired" -> [n.m EXCEPT !.ph = "confirm", !.err = "none",
                                    !.lk = IF On("unclearLock") THEN @ ELSE "no"]
                [] s = "move" -> [n.m EXCEPT !.ph = "waiting", !.lk = "yes"]
                [] OTHER -> [n.m EXCEPT !.ph = "failedN"]
     IN /\ (g.calm => s # "noans")
        /\ IF m.ph = "failedN" THEN Lands(n, m, Tell(Step, m))
           ELSE n' = Both(m) /\ g' = Tell(Step, m)
  /\ UNCHANGED <<o, net>>

\* The manifest of a pull. The last stage goes.
\* code: server/office-move-in-client.ts waitForLockedOffice
\* code: server/office-move-in.ts pull
PullStart ==
  /\ NewIdle /\ n.m.ph = "waiting" /\ g.mids < ManifestMax
  /\ OldSays(n.m.pair) = "move" /\ o.proc = "movelocked"
  /\ LET id == g.mids + 1
         m == [n.m EXCEPT !.ph = "pulling", !.mid = id, !.err = "none", !.lk = "yes"]
     IN /\ o' = [o EXCEPT !.run = id, !.served = 0]
        /\ n' = [Both(m) EXCEPT !.stage = [NoStage EXCEPT !.ver = o.data],
                                !.d = IF "pullStrict" \in Off THEN n.d ELSE @]
        /\ g' = Tell([g EXCEPT !.mids = id], m)
  /\ UNCHANGED net

\* The mutant pulls from the office that still stops: its apps still write.
PullEarly ==
  /\ "pullLocked" \in Off /\ NewIdle /\ n.m.ph = "waiting" /\ g.mids < ManifestMax
  /\ o.proc = "stopping" /\ Knows([pair |-> n.m.pair])
  /\ LET id == g.mids + 1
         m == [n.m EXCEPT !.ph = "pulling", !.mid = id]
     IN /\ o' = [o EXCEPT !.run = id, !.served = 0]
        /\ n' = [Both(m) EXCEPT !.stage = [NoStage EXCEPT !.ver = o.data]]
        /\ g' = [g EXCEPT !.mids = id]
  /\ UNCHANGED net

\* `torn`: something else on the old machine wrote in a file while it was read,
\* also at its second fetch. The copy then names the file, as a missing one.
\* code: server/office-move-in.ts pull
PullEnd ==
  /\ NewIdle /\ n.m.ph = "pulling"
  /\ o.run = n.m.mid /\ o.proc \in {"movelocked", "stopping"}
  /\ \E miss, torn \in BOOLEAN :
       /\ (g.calm => ~miss /\ ~torn)
       /\ LET named == miss \/ (torn /\ On("namesChanged"))
          IN n' = [Both([n.m EXCEPT !.ph = IF named THEN "incomplete" ELSE "staged"])
                     EXCEPT !.stage = [there |-> TRUE, ver |-> n.stage.ver, miss |-> named,
                                       torn |-> torn /\ ~On("namesChanged")]]
  /\ o' = [o EXCEPT !.served = o.run]
  /\ UNCHANGED <<net, g>>

\* The wait or the pull ends with an error: the old office does not know it
\* any more, or the network fails.
PullFails ==
  /\ NewIdle /\ n.m.ph \in {"waiting", "pulling"}
  /\ LET m == [n.m EXCEPT !.ph = IF OldSays(n.m.pair) = "moved" THEN "failedN" ELSE "failedR"]
     IN \/ OldSays(n.m.pair) \in {"gone", "moved", "none"} /\ Lands(n, m, g)
        \/ n.m.ph = "pulling" /\ o.run # n.m.mid /\ Lands(n, m, g)
        \/ ~g.calm /\ g.lost < MaxLost /\ Lands(n, m, [g EXCEPT !.lost = @ + 1])
  /\ UNCHANGED <<o, net>>

\* The pull again from a ready copy whose manifest the old office lost.
PullAgain ==
  /\ On("pullAgain") /\ NewIdle /\ n.m.ph \in {"staged", "incomplete"}
  /\ n.m.err = "stale" /\ May("pullAgain")
  /\ n' = [Both([n.m EXCEPT !.ph = "waiting", !.err = "none"])
             EXCEPT !.d = IF "pullStrict" \in Off THEN n.d ELSE @]
  /\ g' = Step /\ UNCHANGED <<o, net>>

\* A swap.json that is still there goes before `done` is sent. When it does not
\* go, the finish is refused and nothing changed.
\* code: server/office-move-in.ts finish
Finish ==
  /\ NewIdle /\ n.m.ph \in {"staged", "incomplete"} /\ May("finish")
  /\ (g.calm => OldSays(n.m.pair) # "noans")
  /\ LET m == [n.m EXCEPT !.ph = "finishing", !.err = "none"]
     IN \/ /\ n' = [Both(m) EXCEPT !.wait = "done",
                      !.swap = (@ /\ "finishDropsSwap" \in Off) \/ "doneFirst" \in Off]
           /\ Send("done", m.pair, m.mid)
           /\ g' = Step /\ UNCHANGED o
        \/ WriteFails(m)

Copied == IF n.stage.miss THEN "incomplete" ELSE "staged"

\* The old office lost the manifest: only its own code for that says so. A
\* refusal because it is MOVED already must not lead to a new pull.
Lost(a) == \/ <<a, "manifest_not_served">> \in DONE_ANSWERS
           \/ "lostByCode" \in Off /\ <<a, "not_locked">> \in DONE_ANSWERS

\* No 200: the old office's state says whether it got `done`.
\* code: server/office-move-in.ts finish
\* code: server/office-move-in-client.ts oldStateAfterDone
DoneAnswered ==
  /\ n.proc = "normal" /\ n.wait = "done" /\ n.ans # "none"
  /\ LET s == IF n.ans = "ok" THEN "moved" ELSE OldSays(n.m.pair)
         m == IF s = "moved" /\ (n.ans = "ok" \/ On("askAfterDone")) THEN n.m
              ELSE IF s \in {"move", "noans"}
              THEN [n.m EXCEPT !.ph = Copied, !.err = IF Lost(n.ans) THEN "stale" ELSE "none"]
              ELSE [n.m EXCEPT !.ph = "failedN"]
         x == [n EXCEPT !.wait = "none", !.ans = "none"]
     IN IF m.ph = "finishing" THEN n' = [x EXCEPT !.pc = "swapfile"] /\ g' = g
        ELSE Lands(x, m, g)
  /\ UNCHANGED <<o, net>>

\* code: server/office-move-swap.ts writeMoveInSwapFile
WriteSwapFile ==
  /\ n.proc = "normal" /\ n.pc = "swapfile"
  /\ \/ n' = [n EXCEPT !.swap = TRUE, !.pc = "phase"] /\ UNCHANGED <<o, net, g>>
     \/ WriteFails([n.m EXCEPT !.ph = IF On("diskFirst") THEN Copied ELSE "finishing"])

WriteSwapping ==
  /\ n.proc = "normal" /\ n.pc = "phase"
  /\ LET m == [n.m EXCEPT !.ph = "swapping"]
     IN \/ /\ n' = [Both(m) EXCEPT !.proc = "down", !.pc = "none", !.m = NoPairing]
           /\ UNCHANGED <<o, net, g>>
        \/ WriteFails(m)

\* With the disk first, a failure after `finishing` puts the copy's phase back.
\* swap.json goes first: a later cancel that is cut must not leave it with a
\* part of the stage. When it does not go, the ready copy lands all the same.
FinishGoesBack ==
  /\ On("diskFirst") /\ NewIdle /\ n.m.ph = "finishing"
  /\ LET m == [n.m EXCEPT !.ph = Copied]
     IN \/ Lands([n EXCEPT !.swap = @ /\ "backDropsSwap" \in Off], m, g)
        \/ ~g.calm /\ n.swap /\ g.wf < MaxWriteFail /\ Lands(n, m, [g EXCEPT !.wf = @ + 1])
  /\ UNCHANGED <<o, net>>

\* swap.json goes first, then the state, then the stage. A lock may be on its
\* way. Without cancelSwapFirst, swap.json goes last.
\* code: server/office-move-in.ts cancel
CanCancelNew ==
  /\ n.proc = "normal" /\ n.pc = "none" /\ n.wait \in {"none", "lock"}
  /\ n.m.ph \notin {"none"} \cup NO_CANCEL_PHASES /\ n.home.st = "fresh"

\* The cancel or the finish stops after swap.json: a crash, or the state does
\* not go.
SwapCut ==
  /\ ~g.calm /\ n.swap
  /\ \/ On("cancelSwapFirst") /\ CanCancelNew
     \/ On("finishDropsSwap") /\ NewIdle /\ n.m.ph \in {"staged", "incomplete"}
  /\ n' = [n EXCEPT !.swap = FALSE]
  /\ UNCHANGED <<o, net, g>>

CancelNew ==
  /\ CanCancelNew
  /\ May("cancel")
  /\ LET m == [n.m EXCEPT !.lk = IF @ = "asked" THEN "maybe" ELSE @]
     IN g' = [Tell(Step, m) EXCEPT !.cancelled = TRUE]
  /\ n' = [Both(NoPairing) EXCEPT !.pc = "canceltree", !.wait = "none", !.ans = "none",
                                 !.swap = @ /\ "cancelSwapFirst" \in Off]
  /\ net' = {[r EXCEPT !.live = FALSE] : r \in net}
  /\ UNCHANGED o

CancelTree ==
  /\ n.proc = "normal"
  /\ \/ n.pc = "canceltree" /\ n' = [n EXCEPT !.stage = NoStage, !.pc = "cancelswap"]
     \/ n.pc = "cancelswap" /\ n' = [n EXCEPT !.swap = FALSE, !.pc = "none"]
  /\ UNCHANGED <<o, net, g>>

NewCrash ==
  /\ ~g.calm /\ g.crash < MaxCrash /\ n.proc # "down"
  /\ n' = [n EXCEPT !.proc = "down", !.m = NoPairing, !.wait = "none",
                    !.ans = "none", !.pc = "none"]
  /\ net' = {[r EXCEPT !.live = FALSE] : r \in net}
  /\ g' = [g EXCEPT !.crash = @ + 1]
  /\ UNCHANGED o

\* `taint`: the stage holds sign-ins that a lock found there.
LockNew ==
  /\ ~g.calm /\ g.act < MaxAct /\ ~n.lockd
  /\ n' = [n EXCEPT !.lockd = TRUE, !.proc = "down", !.m = NoPairing,
                    !.wait = "none", !.ans = "none", !.pc = "none",
                    !.taint = @ \/ n.stage.there]
  /\ net' = {[r EXCEPT !.live = FALSE] : r \in net}
  /\ g' = [g EXCEPT !.act = @ + 1, !.lockN = TRUE]
  /\ UNCHANGED o

\* The sign-ins leave the stage, at the lock effects and again at the unlock.
\* code: server/office-move-in-lock.ts endMoveInForLockdown
Strip(x) == [x EXCEPT !.taint = @ /\ "stripStage" \in Off]

UnlockNew ==
  /\ n.proc = "lockdown"
  /\ n' = [Strip(n) EXCEPT !.lockd = FALSE, !.proc = "down"]
  /\ g' = [g EXCEPT !.lockN = FALSE]
  /\ UNCHANGED <<o, net>>

\* What the lock effects leave of a move into this office. With swap.json the
\* copy stays: the old office is MOVED. The state goes also then: the swap
\* needs swap.json only.
\* code: server/office-move-in-lock.ts endMoveInForLockdown, removeEndedMoveIn
Locked(x) ==
  IF "lockEndsIn" \in Off THEN x
  ELSE IF x.home.st = "moved" THEN x
  ELSE IF x.swap /\ On("lockKeepsSwap") THEN [x EXCEPT !.d = NoPairing]
  ELSE [x EXCEPT !.d = NoPairing, !.stage = NoStage, !.swap = FALSE, !.taint = FALSE]

\* code: server/office-move-in.ts recoverAtBoot
Recovered ==
  CASE n.d.ph = "finishing" -> [n.d EXCEPT !.ph = Copied]
    [] n.d.ph \in JobPhases ->
         [n.d EXCEPT !.ph = "failedR",
            !.lk = IF @ = "asked" THEN IF On("unclearLock") THEN "maybe" ELSE "no" ELSE @]
    [] OTHER -> n.d

SwapWaits == n.swap /\ ~("wholeHome" \in Off /\ n.home.st = "half")

\* code: server/isomux-office.ts runOfficeMain
NewBoot ==
  /\ n.proc = "down"
  /\ IF n.lockd /\ (On("gateFirst") \/ ~SwapWaits)
     THEN n' = [Strip(Locked(n)) EXCEPT !.proc = "lockdown"] /\ g' = g
     ELSE IF SwapWaits THEN n' = [n EXCEPT !.proc = "swap"] /\ g' = g
     ELSE Lands([n EXCEPT !.proc = "normal"], Recovered, Tell(g, Recovered))
  /\ UNCHANGED <<o, net>>

\* The renames, then the merges and the state `moved`; swap.json goes last.
\* code: server/office-move-swap.ts runMoveInSwapAtBoot
Swap ==
  /\ n.proc = "swap"
  /\ \/ /\ n.home.st = "fresh"
        /\ n' = [n EXCEPT !.home.st = "half"]
     \/ /\ n.home.st = "half"
        /\ n' = [n EXCEPT !.home = [st |-> "moved", ver |-> n.stage.ver, miss |-> n.stage.miss,
                                    torn |-> n.stage.torn, whole |-> n.stage.there],
                          !.d = [NoPairing EXCEPT !.ph = "moved"], !.stage = NoStage,
                          !.swap = FALSE, !.proc = "down",
                          !.lockd = IF On("gateFirst") THEN @ ELSE FALSE]
  /\ UNCHANGED <<o, net, g>>

(* ---- the next steps ----------------------------------------------------- *)
\* What goes on after Calm: the machines and the owner's steps on the page.
Goes ==
  \/ OldStop \/ OldBoot \/ CancelCode \/ CancelEnds \/ UnlockOld
  \/ HandleLock \/ HandleDone
  \/ Lock \/ LockAnswered \/ Retry \/ PullStart \/ PullEnd \/ PullFails
  \/ PullAgain \/ Finish \/ DoneAnswered \/ WriteSwapFile \/ WriteSwapping
  \/ FinishGoesBack \/ CancelNew \/ CancelTree \/ UnlockNew \/ NewBoot \/ Swap

Next ==
  \/ Goes
  \/ Mint \/ EndPairing \/ OldWrite \/ OldCrash(TRUE) \/ OldCrash(FALSE)
  \/ LockOld \/ RestoreOld \/ Timeout \/ Vanish \/ PullEarly
  \/ Redeem \/ NewCrash \/ LockNew \/ SwapCut
  \/ Calm("finish") \/ Calm("back")

Spec == Init /\ [][Next]_vars

(* ---- properties --------------------------------------------------------- *)
NewLive == n.home.st = "moved" /\ n.proc = "normal"
OldLive == o.proc = "normal" \/ o.apps

\* The two never run at the same time, unless a person opened the moved one.
OneLive == ~(NewLive /\ OldLive /\ ~g.opened)

\* After Calm, when no step is left, one office runs with the data.
WayBack ==
  (g.calm /\ ~ENABLED Goes) => (o.proc = "normal" \/ NewLive)
FewSteps == g.steps <= MaxSteps

\* After Calm, a ready copy ends in the new office.
FinishLands == (g.calm /\ g.must /\ ~ENABLED Goes) => NewLive

CopyWhole ==
  n.home.st = "moved" => (n.home.miss \/ (n.home.ver = g.doneVer /\ ~n.home.torn))
\* Only a whole stage goes live, and none after its owner cancelled.
SwapWhole == n.home.st = "moved" => n.home.whole
CancelHolds == ~(n.home.st # "fresh" /\ g.cancelled)
\* While a pull or a cancel changes the stage, no boot takes it for a copy.
StageAtRest ==
  (n.proc = "normal" /\ (n.m.ph = "pulling" \/ n.pc = "canceltree")) =>
    n.d.ph \notin {"staged", "incomplete", "finishing"} /\ ~n.swap
NoHalfHome == n.proc = "normal" => n.home.st # "half"

KnownState == o.st \in OLD_STATES

\* What the new office last said of the lock of a pairing.
Agree ==
  \A p \in Pairs :
    /\ g.told[p] = "no" =>
         /\ ~(o.pair = p /\ o.st \in {"move", "moved"})
         /\ \A r \in net : ~(r.k = "lock" /\ r.pair = p)
    /\ g.told[p] = "yes" => p \in g.locked

\* A written cancel record: no boot is locked for that move.
RecordWins == ~(o.rec /\ o.proc = "movelocked")

LockHolds == /\ g.lockO => o.proc \notin {"normal", "movelocked"}
             /\ g.lockN => n.proc # "normal"
NoWorkingCode ==
  /\ o.proc = "lockdown" => ~o.sess /\ o.st \notin {"code", "paired", "move"}
  /\ n.proc = "lockdown" => n.d.pair = 0
\* No sign-in of a copy that a lock found here goes live after it.
LockEndsCopy == ~(n.home.st = "moved" /\ n.taint)

(* ---- witnesses: each must be reachable ---------------------------------- *)
W_Moved == ~(NewLive /\ g.crash = 0 /\ g.lost = 0)
W_MovedAfterCrashes == ~(NewLive /\ g.crash = MaxCrash)
W_CancelBeforeLock == ~(\E r \in net : ~r.live /\ r.k = "lock" /\ g.cancelled /\ g.crash = 0 /\ g.lost = 0)
W_CancelThenLocked == ~(g.cancelled /\ o.st = "move" /\ n.d.ph = "none" /\ g.crash = 0 /\ g.lost = 0)
W_CancelCut == ~(n.proc = "down" /\ n.d.ph = "none" /\ n.stage.there)
W_LostDone == ~(NewLive /\ n.wait = "none" /\ g.lost = 1 /\ g.crash = 0 /\ g.mids = 1)
W_LateLock == ~(\E r \in net : ~r.live /\ r.k = "lock" /\ n.m.ph = "confirm" /\ o.st = "paired")
W_LateLockLands == ~(n.m.ph = "confirm" /\ o.st = "move")
W_SecondPairing == ~(NewLive /\ o.pair = 2)
W_LateMeetsSecond == ~(\E r \in net : r.pair < o.pair /\ o.st = "paired")
W_PullAgain == ~(NewLive /\ g.mids = 2 /\ g.lost = 0 /\ g.crash = 1)
W_SwapResumed == ~(n.proc = "down" /\ n.home.st = "half")
W_Missing == ~(NewLive /\ n.home.miss)
W_CancelledDuringPull == ~(n.m.ph = "pulling" /\ o.st = "none" /\ o.proc = "normal")
W_BackAfterCrashInCancel == ~(o.proc = "down" /\ o.rec /\ o.st = "move")
W_UnlockThenSwap == ~(NewLive /\ g.act = 1 /\ g.crash = 0 /\ g.wf = 0 /\ n.home.st = "moved" /\ ~g.lockN /\ g.doneVer = 0 /\ o.st = "moved" /\ g.lost = 0)
W_WriteFailLands == ~(NewLive /\ g.wf = 1)
W_BackKeepsSwap == ~(n.m.ph = "staged" /\ n.swap)
W_LockedInMemory == ~(n.m.ph = "waiting" /\ n.d.ph = "locking")
W_FailedPairOverFinishing == ~(n.m.ph = "failedR" /\ n.m.pair = 2 /\ n.d.ph = "finishing" /\ n.d.pair = 1)
W_FailedInMemory == ~(n.m.ph = "failedR" /\ n.m.pair = 1 /\ n.d.ph = "none")
W_CalmFinish == ~(g.calm /\ g.must /\ NewLive)
W_CalmBack == ~(g.calm /\ g.goal = "back" /\ g.locked # {} /\ o.proc = "normal")
=============================================================================
