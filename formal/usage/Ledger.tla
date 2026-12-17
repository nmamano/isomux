------------------------------ MODULE Ledger ------------------------------
(***************************************************************************)
(* One usage ledger: the sessions.json entry of a session (an agent's, in  *)
(* server/persistence.ts, or a schedule run's, in                          *)
(* server/cronjob-persistence.ts, which is the same code). Pure operators, *)
(* one per server function, so Trace.tla can check them against the real  *)
(* functions without the state machine of Usage.tla.                       *)
(*                                                                         *)
(* One token field stands for the four (input, output, cache read, cache   *)
(* creation): the code treats them alike. Costs are integers.              *)
(*                                                                         *)
(* `split` is the usage split's starter sum (server/usage-split.ts): one   *)
(* starter stands for the five, as the code adds to one of them alike. The *)
(* split's counters and estimates ride the same write and are not here.   *)
(***************************************************************************)
EXTENDS Integers, Sequences, TLC

CONSTANTS
    NoUsage,  \* an absent usage struct (`usage`, `priorRunsUsage`)
    NoBase,   \* no `resumeCostBaseUSD`
    NoId,     \* no `lastAccountedUsageId`, or a turn with no usageId
    NoCost,   \* restoredCostUSD = null: the backend restarts at zero
    \* restoredCostUSD = "last-reported". A model value, not the string: a
    \* restored cost is also a number, and TLC refuses to compare a string
    \* with a number.
    LastReported

\* A usage struct, and the ledger record.
Usage(tok, cost) == [tok |-> tok, cost |-> cost]
EmptyLedger ==
    [cur |-> NoUsage, prior |-> NoUsage, base |-> NoBase, lastId |-> NoId,
     split |-> NoUsage]

\* The split's sum; an absent split is zero.
SplitSum(l) == IF l.split = NoUsage THEN Usage(0, 0) ELSE l.split

\* accumulateSessionUsage / accumulateRunSessionUsage: the ledger after a
\* report. mode \in {"cumulative", "turn"}; uid \in UIDs \cup {NoId}. The
\* cumulative the caller gets back is the new ledger's cur. The split takes
\* the tokens and the cost the write added, after the dedupe; a cumulative
\* cost that goes down gives a negative delta, unclamped.
LAccumulate(l, tok, cost, mode, uid) ==
    LET isTurn == mode = "turn"
        prevTok == IF l.cur = NoUsage THEN 0 ELSE l.cur.tok
        counted == IF l.cur = NoUsage THEN 0 ELSE l.cur.cost
        \* A cumulative cost below what the run counted re-anchors the base
        \* (only when there is one); the new base can be 0 or below.
        base == IF ~isTurn /\ l.base # NoBase /\ cost - l.base < counted
                THEN cost - counted
                ELSE l.base
        newCost == IF isTurn THEN counted + cost
                   ELSE cost - (IF base = NoBase THEN 0 ELSE base)
    IN IF isTurn /\ uid # NoId /\ l.lastId = uid
       THEN l  \* the same turn again: nothing is written
       ELSE [l EXCEPT !.cur = Usage(prevTok + tok, newCost),
                      !.base = base,
                      !.lastId = IF isTurn /\ uid # NoId THEN uid ELSE @,
                      !.split = Usage(SplitSum(l).tok + tok,
                                      SplitSum(l).cost + newCost - counted)]

\* rollSessionUsageOnResume / rollRunSessionUsageOnResume with
\* setResumeCostBase. restored \in Nat \cup {LastReported, NoCost}. The
\* split is never rolled.
\* setResumeCostBase: the base a resumed backend counts on from. Read
\* before the roll: the raw total the previous run last reported.
NextBase(l, restored) ==
    IF restored = NoCost THEN NoBase
    ELSE LET lastReported == (IF l.base = NoBase THEN 0 ELSE l.base)
                             + (IF l.cur = NoUsage THEN 0 ELSE l.cur.cost)
             next == IF restored = LastReported THEN lastReported
                     ELSE IF restored < lastReported THEN restored
                     ELSE lastReported
         \* A base of 0 counts on from zero: the same as no base.
         IN IF next > 0 THEN next ELSE NoBase

LRoll(l, restored) ==
    LET based == [l EXCEPT !.base = NextBase(l, restored)]
        u == l.cur
        p == IF l.prior = NoUsage THEN Usage(0, 0) ELSE l.prior
    IN IF u = NoUsage \/ (u.tok = 0 /\ u.cost = 0)
       THEN based  \* nothing to roll
       ELSE [based EXCEPT !.prior = Usage(p.tok + u.tok, p.cost + u.cost),
                          !.cur = NoUsage]

\* setRestoredResumeCost / setRunRestoredResumeCost (refineResumeCostBase):
\* the cost a resumed Claude CLI restores, read on the agent's host after the
\* roll and before the run's first report. restored \in Nat. Only while the
\* run has counted nothing (no usage, or the all-zero usage a roll keeps):
\* the base becomes the lower of it and the last report.
LRefine(l, restored) ==
    IF l.cur # NoUsage /\ (l.cur.tok # 0 \/ l.cur.cost # 0)
    THEN l
    ELSE [l EXCEPT !.base = NextBase(l, restored)]

\* persistSessionFork on the child's ledger: a fork is a new entry that
\* counts from zero (task 84d3ef54); the fork metadata is not ledger state.
LFork(l) == EmptyLedger

\* readAgentUsage's lifetime / readCronjobLifetimeUsage over a set of
\* ledgers (a function from session ids to ledgers): the sum of prior + cur,
\* as [tok, cost].
Total(l) ==
    LET u == IF l.cur = NoUsage THEN Usage(0, 0) ELSE l.cur
        p == IF l.prior = NoUsage THEN Usage(0, 0) ELSE l.prior
    IN Usage(u.tok + p.tok, u.cost + p.cost)

RECURSIVE SumTotals(_, _)
SumTotals(ledgers, S) ==
    IF S = {} THEN Usage(0, 0)
    ELSE LET s == CHOOSE x \in S : TRUE
             rest == SumTotals(ledgers, S \ {s})
         IN Usage(rest.tok + Total(ledgers[s]).tok,
                  rest.cost + Total(ledgers[s]).cost)

LLifetime(ledgers) == SumTotals(ledgers, DOMAIN ledgers)

=============================================================================
