------------------------------ MODULE Usage ------------------------------
(***************************************************************************)
(* How an agent's usage is counted (README.md). Up to two sessions of one *)
(* agent, or of one schedule run (the same ledger code): the first one,    *)
(* and a second one that is a fork of it or a fresh session (a clear or a  *)
(* handoff). At most one engine process runs at a time. Each turn spends   *)
(* tokens and cost; its report reaches the ledger, or is lost; a process   *)
(* ends cleanly or is killed (a server restart); a new process of a        *)
(* session that ran before is a resume, which rolls the ledger.            *)
(*                                                                         *)
(* The ledger steps are Ledger.tla's operators, which the trace check      *)
(* compares with the server's functions. What the engines do is copied     *)
(* from their adapters and from the assumptions in README.md.              *)
(***************************************************************************)
EXTENDS Ledger, FiniteSets

CONSTANTS
    Engine,       \* "claude", "codex" or "opencode"
    S1, S2,       \* the first session, and the second one
    MaxTurns,     \* turns, over both sessions
    MaxStarts,    \* process starts (and failed starts), over both sessions
    Values,       \* the tokens and the cost one turn can take
    Absent,       \* no sessions.json entry
    None,         \* no process, no report
    LoseReports,  \* a report can be lost while its process runs
    Kills,        \* a process can be killed (no cost-state written at its end)
    Unreadable,   \* a resume can fail to read the Claude transcript
    WriteFail,    \* a sessions.json save can fail
    ReadFail,     \* the read of a write can fail (readSessionsMap throws)
    RefineFail,   \* the refine's own write can fail too
    OfficeNull,   \* a Claude resume's answer can be null while the CLI reads the row
    Redeliver,    \* OpenCode can report a turn's completion again
    Mutant        \* "none", or the name of one wrong version (README.md)

ASSUME Engine \in {"claude", "codex", "opencode"}
ASSUME Values \subseteq Nat

Sessions == {S1, S2}

VARIABLES
    led,        \* sessions.json: the ledger of each session, or Absent
    created,    \* the sessions that exist
    hadRun,     \* sessions whose next process is a resume
    forkOf,     \* the parent of a fork, or None
    alive,      \* the session whose process runs, or None
    pend,       \* the report of the process's last turn, not yet handled
    dup,        \* OpenCode: the last completion of each session, which can come again
    \* Claude: the process's cumulative cost counter, the transcript's last
    \* cost-state, and the counter value up to which the ledger has counted.
    pc, cs, reached,
    \* Codex: the thread total, and the adapter's state.
    tTotal, lastCum, resumedProc, baselineSet,
    \* Ghosts: what the turns of each session really used, what a fault
    \* lost for good, the ledger's lifetime at the fork (for a mutant), the
    \* steps taken, the branches taken (witnesses).
    spentTok, spentCost, gapTok, gapCost, forkBase, turns, starts, seen

engine == <<pc, cs, reached, tTotal, lastCum, resumedProc, baselineSet>>
ghost == <<spentTok, spentCost, gapTok, gapCost, forkBase, turns, starts, seen>>
vars == <<led, created, hadRun, forkOf, alive, pend, dup, pc, cs, reached, tTotal, lastCum, resumedProc, baselineSet,
         spentTok, spentCost, gapTok, gapCost, forkBase, turns, starts, seen>>

Max(a, b) == IF a >= b THEN a ELSE b
SumOver(f) ==
    LET RECURSIVE Sum(_)
        Sum(S) == IF S = {} THEN 0
                  ELSE LET x == CHOOSE x \in S : TRUE IN f[x] + Sum(S \ {x})
    IN Sum(DOMAIN f)

\* The entries on disk, as LLifetime reads them.
Present == [s \in {x \in Sessions : led[x] # Absent} |-> led[s]]

\* The outcomes of one sessions.json write: its read fails, or its save.
Outcomes == {"ok"} \cup (IF WriteFail THEN {"fail"} ELSE {})
                   \cup (IF ReadFail THEN {"readFail"} ELSE {})

\* The outcomes of the refine's own write.
RefineOutcomes == IF RefineFail THEN Outcomes ELSE {"ok"}

\* A write whose read failed saves nothing (updateSessionsMap). Mutant
\* "ReadWipes": the read gives {} and the write saves only s's entry, as
\* before task d3401bdb.
Wipes(outcome) == outcome = "readFail" /\ Mutant = "ReadWipes"
Saved(outcome) == outcome = "ok" \/ Wipes(outcome)

\* The disk after a write of s that writes `l`.
Write(outcome, s, l) ==
    CASE outcome = "ok"   -> [led EXCEPT ![s] = l]
      [] Wipes(outcome)   -> [x \in Sessions |-> IF x = s THEN l ELSE Absent]
      [] OTHER            -> led

\* The ledger a write of s starts from.
Loaded(outcome, s) ==
    IF Wipes(outcome) \/ led[s] = Absent THEN EmptyLedger ELSE led[s]

Init ==
    /\ led = [s \in Sessions |-> Absent]
    /\ created = {S1}
    /\ hadRun = {}
    /\ forkOf = [s \in Sessions |-> None]
    /\ alive = None
    /\ pend = None
    /\ dup = [s \in Sessions |-> None]
    /\ pc = 0
    /\ cs = [s \in Sessions |-> 0]
    /\ reached = [s \in Sessions |-> 0]
    /\ tTotal = [s \in Sessions |-> 0]
    /\ lastCum = 0
    /\ resumedProc = FALSE
    /\ baselineSet = FALSE
    /\ spentTok = [s \in Sessions |-> 0]
    /\ spentCost = [s \in Sessions |-> 0]
    /\ gapTok = 0
    /\ gapCost = 0
    /\ forkBase = Usage(0, 0)
    /\ turns = 0
    /\ starts = 0
    /\ seen = {}

-----------------------------------------------------------------------------
(* Starting a process. A resume rolls the ledger first                    *)
(* (agent-manager.ts createSession, cronjob-manager.ts for a run). For     *)
(* Claude the roll records the last report ("last-reported"), and the      *)
(* backend then reads the cost the CLI restores on the agent's host, after *)
(* the resume step and before the CLI starts, and refines the base to it   *)
(* (setRestoredResumeCost). Both are one step here: no report of the new   *)
(* process can come between them (README.md, assumption A5). A refine      *)
(* whose read or save fails stops the start, as a roll's does.             *)

\* The roll's restoredCostUSD.
Restore == IF Engine # "claude" \/ Mutant = "NoBase" THEN NoCost
           ELSE LastReported

\* LRoll, or the mutant at the call site.
RollLedger(l) ==
    LET curCost == IF l.cur = NoUsage THEN 0 ELSE l.cur.cost
        rolled == LRoll(l, IF Mutant = "LastReportedNoBase" /\ Restore = LastReported
                           THEN curCost ELSE Restore)
    IN IF Mutant = "RollKeepsCur" THEN [rolled EXCEPT !.cur = l.cur]
       \* The split rolled as usage is: emptied at the resume.
       ELSE IF Mutant = "SplitRolled" THEN [rolled EXCEPT !.split = NoUsage]
       ELSE rolled

\* LRefine with the cost the CLI restores, or the mutant at the call site.
RefineLedger(l, s) ==
    IF Mutant = "NoMin"
    THEN IF l.cur # NoUsage /\ (l.cur.tok # 0 \/ l.cur.cost # 0) THEN l
         ELSE [l EXCEPT !.base = IF cs[s] > 0 THEN cs[s] ELSE NoBase]
    ELSE LRefine(l, cs[s])

\* The roll of s (no write when s has no entry: the function returns).
RollTags(l) ==
    (IF Restore = LastReported THEN {"rollLastReported"} ELSE {})
    \cup (IF l.cur # NoUsage /\ l.cur.tok = 0 /\ l.cur.cost = 0
          THEN {"rollZeroSkip"} ELSE {})
    \cup (IF l.cur # NoUsage /\ (l.cur.tok > 0 \/ l.cur.cost > 0)
          THEN {"rollMoves"} ELSE {})

\* The refine of s after the roll, on the ledger l the roll left.
RefineTags(l, s) ==
    LET lastReported == (IF l.base = NoBase THEN 0 ELSE l.base)
                        + (IF l.cur = NoUsage THEN 0 ELSE l.cur.cost)
    IN (IF cs[s] > 0 /\ cs[s] <= lastReported THEN {"refineRestored"} ELSE {})
       \cup (IF cs[s] > lastReported THEN {"refineMinReported"} ELSE {})

\* The roll saves: s has an entry and the roll changes it.
RollSaves(s) == led[s] # Absent /\ RollLedger(led[s]) # led[s]

\* The roll throws, and the start stops (rollSessionUsageOnResume): its read
\* fails, or it saves and the save fails. Mutant "RollGoesOn": the start
\* goes on, as before task d3401bdb.
RollStops(s, outcome) ==
    /\ Mutant # "RollGoesOn"
    /\ \/ outcome = "readFail"
       \/ outcome = "fail" /\ RollSaves(s)

Roll(s, outcome) ==
    IF outcome = "ok" /\ RollSaves(s)
    THEN [led EXCEPT ![s] = RollLedger(led[s])]
    ELSE led

\* The disk d after the refine of s. Its own write: a read or a save that
\* fails saves nothing (also before task d3401bdb: the lenient load gave {},
\* which has no entry to refine).
Refine(d, s, outcome) ==
    IF d[s] = Absent \/ outcome # "ok" THEN d
    ELSE [d EXCEPT ![s] = RefineLedger(d[s], s)]

\* The refine throws, and the start stops (setRestoredResumeCost): its read
\* fails, or it saves and the save fails. On a runner host the CLI has
\* started and is killed before any output (README.md, A5). Mutant
\* "RefineGoesOn": the start goes on, as before task 99f1d1ec.
RefineStops(d, s, outcome) ==
    /\ Mutant # "RefineGoesOn"
    /\ \/ outcome = "readFail"
       \/ outcome = "fail" /\ d[s] # Absent /\ RefineLedger(d[s], s) # d[s]

\* Whether a resumed process refines: a Claude one, and not the NoBase
\* mutant (the code before a resume base) or the NoRefine mutant (the code
\* before task a68f2849 for a transcript the office could not read).
Refines == Engine = "claude" /\ Mutant \notin {"NoBase", "NoRefine"}

\* A session that exists and runs no process starts one. `fails`: the start
\* stops after the roll (a later check of createSession throws). A Claude
\* resume whose host cannot read the transcript (`readable` FALSE; a
\* missing or unreadable file) always stops: the CLI cannot read it either,
\* and the engine's error starts a new conversation. The refine runs only
\* for a start that runs, with its own write outcome, and only on an
\* answer: `answered` FALSE (OfficeNull) is a null answer while the CLI
\* reads the row (README.md, A5): no refine, and the start goes on.
Start(s, readable, answered, outcome, refineOutcome, fails) ==
    LET stops == s \in hadRun /\ RollStops(s, outcome)
        asks == s \in hadRun /\ Refines /\ ~fails /\ ~stops
        refines == asks /\ answered
        rolled == Roll(s, outcome)
        refineStops == refines /\ RefineStops(rolled, s, refineOutcome)
        halts == fails \/ stops \/ refineStops
    IN
    /\ alive = None
    /\ s \in created
    /\ starts < MaxStarts
    /\ readable \in (IF Engine = "claude" /\ Unreadable THEN BOOLEAN ELSE {TRUE})
    /\ (s \in hadRun /\ ~readable) => fails
    /\ answered \in (IF asks /\ OfficeNull THEN BOOLEAN ELSE {TRUE})
    /\ ~refines => refineOutcome = "ok"
    /\ starts' = starts + 1
    /\ IF s \in hadRun
       THEN /\ led' = IF refines THEN Refine(rolled, s, refineOutcome)
                     ELSE rolled
            /\ seen' = seen \cup RollTags(IF led[s] = Absent THEN EmptyLedger
                                          ELSE led[s])
                         \cup (IF stops THEN {"rollStop-" \o outcome} ELSE {})
                         \cup (IF refines /\ rolled[s] # Absent
                               THEN RefineTags(rolled[s], s) ELSE {})
                         \cup (IF refineStops THEN {"refineStop-" \o refineOutcome}
                               ELSE {})
                         \cup (IF ~answered THEN {"officeNull"} ELSE {})
                         \cup (IF ~readable THEN {"unreadable"} ELSE {})
       ELSE UNCHANGED <<led, seen>>
    /\ IF halts
       THEN UNCHANGED <<alive, pc, reached, lastCum, resumedProc, baselineSet, pend>>
       ELSE /\ alive' = s
            \* The CLI counts on from the session's last cost-state; spend
            \* up to that value that the ledger counted stays counted.
            /\ pc' = cs[s]
            /\ reached' = [reached EXCEPT ![s] = IF @ < cs[s] THEN @ ELSE cs[s]]
            /\ lastCum' = 0
            /\ resumedProc' = (s \in hadRun)
            /\ baselineSet' = FALSE
            \* Codex can replay the last persisted usage of a resumed thread
            \* under an old turn id: a report of zero.
            /\ pend' \in (IF Engine = "codex" /\ s \in hadRun
                          THEN {None, [tok |-> 0, cost |-> 0, mode |-> "cumulative",
                                       uid |-> NoId, dTok |-> 0, dCost |-> 0,
                                       replay |-> TRUE]}
                          ELSE {None})
    /\ hadRun' = hadRun \cup (IF halts THEN {} ELSE {s})
    /\ UNCHANGED <<created, forkOf, dup, cs, tTotal>>
    /\ UNCHANGED <<spentTok, spentCost, gapTok, gapCost, forkBase, turns>>

-----------------------------------------------------------------------------
(* A turn of the running process, and its report.                         *)

Turn(tok, c) ==
    LET s == alive
        cost == IF Engine = "codex" THEN 0 ELSE c
        \* Codex: the thread total after the turn, and the adapter's delta.
        \* On a resumed thread the first own report sets the baseline to
        \* total - last (codex/adapter.ts thread/tokenUsage/updated).
        t1 == tTotal[s] + tok
        base == IF resumedProc /\ ~baselineSet /\ Mutant # "CodexNoBaseline"
                THEN t1 - tok ELSE lastCum
    IN
    /\ alive # None
    /\ pend = None
    /\ turns < MaxTurns
    /\ turns' = turns + 1
    /\ spentTok' = [spentTok EXCEPT ![s] = @ + tok]
    /\ spentCost' = [spentCost EXCEPT ![s] = @ + cost]
    /\ CASE Engine = "claude" ->
              /\ pc' = pc + cost
              /\ pend' = [tok |-> tok, cost |-> pc + cost, mode |-> "cumulative",
                          uid |-> NoId, dTok |-> tok, dCost |-> cost,
                          replay |-> FALSE]
              /\ UNCHANGED <<tTotal, lastCum, baselineSet>>
         [] Engine = "codex" ->
              /\ tTotal' = [tTotal EXCEPT ![s] = t1]
              /\ lastCum' = t1
              /\ baselineSet' = (baselineSet \/ resumedProc)
              /\ pend' = [tok |-> t1 - base, cost |-> 0, mode |-> "cumulative",
                          uid |-> NoId, dTok |-> tok, dCost |-> 0, replay |-> FALSE]
              /\ UNCHANGED pc
         [] Engine = "opencode" ->
              /\ pend' = [tok |-> tok, cost |-> cost, mode |-> "turn",
                          uid |-> turns + 1, dTok |-> tok, dCost |-> cost,
                          replay |-> FALSE]
              /\ UNCHANGED <<pc, tTotal, lastCum, baselineSet>>
    /\ UNCHANGED <<led, created, hadRun, forkOf, alive, dup, cs, reached,
                   resumedProc, gapTok, gapCost, forkBase, starts, seen>>

\* accumulateSessionUsage with a report.
AccTags(l, r) ==
    LET counted == IF l.cur = NoUsage THEN 0 ELSE l.cur.cost
    IN (IF r.mode = "cumulative" /\ l.base # NoBase /\ r.cost - l.base < counted
        THEN {"accReanchor"} ELSE {})
       \cup (IF r.mode = "cumulative" /\ l.base # NoBase /\ r.cost - l.base >= counted
             THEN {"accBased"} ELSE {})
       \cup (IF r.mode = "turn" /\ r.uid # NoId /\ l.lastId = r.uid
             THEN {"accDedupe"} ELSE {})
       \cup (IF r.replay THEN {"accReplay"} ELSE {})

Accumulate(r, outcome) ==
    LET s == alive
        l == Loaded(outcome, s)
        uid == IF Mutant = "NoDedupe" THEN NoId ELSE r.uid
        \* Mutant "SplitNoDedupe": the split is added before the dedupe.
        dupe == r.mode = "turn" /\ uid # NoId /\ l.lastId = uid
        acc == IF Mutant = "SplitNoDedupe" /\ dupe
               THEN [l EXCEPT !.split = Usage(SplitSum(l).tok + r.tok,
                                              SplitSum(l).cost + r.cost)]
               ELSE LAccumulate(l, r.tok, r.cost, r.mode, uid)
    IN /\ led' = Write(outcome, s, acc)
       /\ seen' = seen \cup AccTags(l, r)
                       \cup (IF outcome # "ok" THEN {"accWrite-" \o outcome} ELSE {})

\* The report reaches the server. A write that saves nothing loses the
\* turn's tokens and a turn cost for good; a cumulative cost is carried by
\* the next one.
Deliver(outcome) ==
    /\ pend # None
    /\ outcome \in Outcomes
    /\ Accumulate(pend, outcome)
    /\ reached' = IF Engine = "claude" /\ Saved(outcome)
                  THEN [reached EXCEPT ![alive] = pend.cost] ELSE reached
    /\ gapTok' = gapTok + (IF ~Saved(outcome) THEN pend.dTok ELSE 0)
    /\ gapCost' = gapCost + (IF ~Saved(outcome) /\ pend.mode = "turn"
                             THEN pend.dCost ELSE 0)
    \* `lost`: the gap above holds this turn until a later delivery counts it.
    /\ dup' = IF Engine = "opencode" /\ ~pend.replay
              THEN [dup EXCEPT ![alive] = [r |-> pend, lost |-> ~Saved(outcome)]]
              ELSE dup
    /\ pend' = None
    /\ UNCHANGED <<created, hadRun, forkOf, alive, pc, cs, tTotal, lastCum,
                   resumedProc, baselineSet>>
    /\ UNCHANGED <<spentTok, spentCost, forkBase, turns, starts>>

\* OpenCode reports the last completion of the session again.
DeliverAgain(outcome) ==
    /\ Redeliver
    /\ alive # None
    /\ pend = None
    /\ dup[alive] # None
    /\ outcome \in Outcomes
    /\ Accumulate(dup[alive].r, outcome)
    \* A turn whose first write failed is counted now: it leaves the gap.
    /\ LET d == dup[alive]
           counts == d.lost /\ outcome = "ok"
       IN /\ gapTok' = gapTok - (IF counts THEN d.r.dTok ELSE 0)
          /\ gapCost' = gapCost - (IF counts THEN d.r.dCost ELSE 0)
          /\ dup' = [dup EXCEPT ![alive].lost = d.lost /\ ~counts]
    /\ UNCHANGED <<created, hadRun, forkOf, alive, pend>>
    /\ UNCHANGED engine
    /\ UNCHANGED <<spentTok, spentCost, forkBase, turns, starts>>

\* A report lost while its process runs.
Lose ==
    /\ LoseReports
    /\ pend # None
    /\ pend' = None
    /\ gapTok' = gapTok + pend.dTok
    /\ gapCost' = gapCost + (IF pend.mode = "turn" THEN pend.dCost ELSE 0)
    /\ seen' = seen \cup {"lost"}
    /\ UNCHANGED <<led, created, hadRun, forkOf, alive, dup>>
    /\ UNCHANGED engine
    /\ UNCHANGED <<spentTok, spentCost, forkBase, turns, starts>>

-----------------------------------------------------------------------------
(* The Claude CLI writes a cost-state row (its counter) at any step of a  *)
(* process, and at a clean end.                                            *)

CostState ==
    /\ Engine = "claude"
    /\ alive # None
    /\ cs[alive] # pc
    /\ cs' = [cs EXCEPT ![alive] = pc]
    /\ UNCHANGED <<led, created, hadRun, forkOf, alive, pend, dup, pc, reached,
                   tTotal, lastCum, resumedProc, baselineSet>>
    /\ UNCHANGED ghost

\* The process ends. A report still in flight is lost (session-manager.ts
\* consume() drops the events of a session that is no longer bound). The
\* Claude spend past both the ledger's count and the transcript's last
\* cost-state is lost for good.
End(clean) ==
    LET s == alive
        cs1 == IF Engine = "claude" /\ clean THEN pc ELSE cs[s]
    IN
    /\ alive # None
    /\ clean \/ Kills
    /\ alive' = None
    /\ pend' = None
    /\ cs' = [cs EXCEPT ![s] = cs1]
    /\ gapTok' = gapTok + (IF pend # None THEN pend.dTok ELSE 0)
    /\ gapCost' = gapCost
                  + (IF pend # None /\ pend.mode = "turn" THEN pend.dCost ELSE 0)
                  + (IF Engine = "claude" THEN pc - Max(reached[s], cs1) ELSE 0)
    /\ seen' = seen \cup (IF ~clean /\ Engine = "claude" /\ cs1 < pc
                          THEN {"killPastCostState"} ELSE {})
    /\ UNCHANGED <<led, created, hadRun, forkOf, dup, pc, reached, tTotal,
                   lastCum, resumedProc, baselineSet>>
    /\ UNCHANGED <<spentTok, spentCost, forkBase, turns, starts>>

-----------------------------------------------------------------------------
(* The second session: a fork of the first (persistSessionFork, a new      *)
(* entry at zero) or a fresh session (a clear or a handoff).              *)

NewSession(fork, outcome) ==
    /\ S2 \notin created
    /\ alive = None
    /\ created' = created \cup {S2}
    /\ IF fork
       THEN /\ S1 \in hadRun
            /\ outcome \in Outcomes
            /\ led' = Write(outcome, S2, LFork(EmptyLedger))
            /\ hadRun' = hadRun \cup {S2}  \* the child is resumed
            /\ forkOf' = [forkOf EXCEPT ![S2] = S1]
            \* A Codex child thread may hold the parent's total (assumed).
            /\ tTotal' = [tTotal EXCEPT ![S2] = tTotal[S1]]
            /\ forkBase' = IF led[S1] = Absent THEN Usage(0, 0) ELSE Total(led[S1])
            /\ seen' = seen \cup {"fork"}
       ELSE /\ UNCHANGED <<led, hadRun, forkOf, tTotal, forkBase>>
            /\ seen' = seen \cup {"fresh"}
    \* The SDK fork copies no cost-state row: the child counts from zero.
    /\ UNCHANGED <<alive, pend, dup, pc, cs, reached, lastCum, resumedProc,
                   baselineSet>>
    /\ UNCHANGED <<spentTok, spentCost, gapTok, gapCost, turns, starts>>

Next ==
    \/ \E s \in Sessions, r \in BOOLEAN, a \in BOOLEAN, o \in Outcomes,
          ro \in RefineOutcomes, f \in BOOLEAN :
          Start(s, r, a, o, ro, f)
    \/ \E tok \in Values, c \in Values : Turn(tok, c)
    \/ \E o \in Outcomes : Deliver(o)
    \/ \E o \in Outcomes : DeliverAgain(o)
    \/ Lose
    \/ CostState
    \/ \E clean \in BOOLEAN : End(clean)
    \/ \E fork \in BOOLEAN, o \in Outcomes : NewSession(fork, o)

Spec == Init /\ [][Next]_vars

\* The state without the witness tags: the VIEW of every model but the
\* witnesses, so the tags do not multiply the states.
NoSeen == <<led, created, hadRun, forkOf, alive, pend, dup, pc, cs, reached,
            tTotal, lastCum, resumedProc, baselineSet, spentTok, spentCost,
            gapTok, gapCost, forkBase, turns, starts>>

-----------------------------------------------------------------------------
(* Properties.                                                             *)

\* What the report shows: LLifetime over the entries on disk. Mutant
\* "ForkBase" subtracts the parent's total at the fork, as main did before
\* task 84d3ef54.
Lifetime ==
    LET l == LLifetime(Present)
    IN IF Mutant = "ForkBase" /\ forkOf[S2] # None
       THEN Usage(l.tok - forkBase.tok, l.cost - forkBase.cost)
       ELSE l

\* Spend not counted yet, that a later report still brings: the report in
\* flight, and for Claude the counter past what the ledger counted (in the
\* process, or in the last cost-state).
PendTok == IF pend # None THEN pend.dTok ELSE 0
PendCost ==
    IF Engine = "claude"
    THEN SumOver([s \in Sessions |->
            IF alive = s THEN pc - reached[s]
            ELSE Max(cs[s], reached[s]) - reached[s]])
    ELSE IF pend # None /\ pend.mode = "turn" THEN pend.dCost ELSE 0

\* Every turn is counted once: the lifetime is what the turns used, less
\* what a fault lost for good and what is still on its way.
CountedOnce ==
    Lifetime = Usage(SumOver(spentTok) - gapTok - PendTok,
                     SumOver(spentCost) - gapCost - PendCost)

\* No turn is counted twice: no session counts more than its turns used.
NoDoubleCount ==
    /\ Lifetime.tok <= SumOver(spentTok)
    /\ Lifetime.cost <= SumOver(spentCost)
    /\ \A s \in DOMAIN Present :
          /\ Total(Present[s]).tok <= spentTok[s]
          /\ Total(Present[s]).cost <= spentCost[s]

\* The usage split's starters sum to the entry's total (server/usage-split.ts).
SplitMatchesTotal ==
    \A s \in DOMAIN Present : SplitSum(Present[s]) = Total(Present[s])

\* The lifetime a member sees never goes down.
LifetimeNeverDrops ==
    [][Lifetime'.tok >= Lifetime.tok /\ Lifetime'.cost >= Lifetime.cost]_vars

TypeOK ==
    /\ alive \in Sessions \cup {None}
    /\ \A s \in Sessions : led[s] = Absent \/ led[s].lastId \in Nat \cup {NoId}

-----------------------------------------------------------------------------
(* Witnesses: each is broken when its branch is taken (check.sh).          *)

W(tag) == tag \notin seen
W_RefineRestored == W("refineRestored")
W_RefineMinReported == W("refineMinReported")
\* A refine whose save or read fails stops the start.
W_RefineWriteFail == W("refineStop-fail")
W_RefineReadFail == W("refineStop-readFail")
\* A null answer while the CLI reads the row: no refine.
W_OfficeNull == W("officeNull")
W_Unreadable == W("unreadable")
W_RollLastReported == W("rollLastReported")
W_RollZeroSkip == W("rollZeroSkip")
W_RollMoves == W("rollMoves")
W_AccBased == W("accBased")
W_AccReanchor == W("accReanchor")
W_AccDedupe == W("accDedupe")
W_AccReplay == W("accReplay")
W_Lost == W("lost")
W_KillPastCostState == W("killPastCostState")
W_Fork == W("fork")
W_Fresh == W("fresh")
W_AccWriteFail == W("accWrite-fail")
W_AccReadFail == W("accWrite-readFail")
\* A roll whose save or read fails stops the start.
W_RollWriteFail == W("rollStop-fail")
W_RollReadFail == W("rollStop-readFail")
\* A fork's own turn is counted in its ledger.
W_ForkCounts ==
    ~(forkOf[S2] # None /\ led[S2] # Absent
      /\ Total(led[S2]).tok + Total(led[S2]).cost > 0)
\* A resumed Codex thread's report after its baseline counts tokens.
W_CodexResumedTokens ==
    ~(Engine = "codex" /\ resumedProc /\ baselineSet /\ alive # None
      /\ pend # None /\ pend.tok > 0)
=============================================================================
