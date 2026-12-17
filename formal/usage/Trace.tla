------------------------------ MODULE Trace ------------------------------
(***************************************************************************)
(* The trace check. trace.ts runs random op sequences on the server's real *)
(* ledger functions and writes each op as one line of TraceLines.tla: the *)
(* ledgers before and after it, its arguments and the report's lifetime   *)
(* after it. Each line is an initial state here, and TraceAgrees checks    *)
(* that Ledger.tla's operators give what the code wrote. No step is taken. *)
(***************************************************************************)
EXTENDS Ledger, TraceLines, TLC

VARIABLE k

\* An absent value is << >>, a present one <<v>> (trace.ts).
Opt(x, none) == IF x = << >> THEN none ELSE x[1]

AsLedger(e) ==
    [cur |-> Opt(e.cur, NoUsage), prior |-> Opt(e.prior, NoUsage),
     base |-> Opt(e.base, NoBase), lastId |-> Opt(e.lastId, NoId),
     split |-> Opt(e.split, NoUsage)]

Restored(r) ==
    CASE r.kind = "null" -> NoCost
      [] r.kind = "last" -> LastReported
      [] r.kind = "num"  -> r.v

AsLedgers(m) == [s \in DOMAIN m |-> AsLedger(m[s])]

\* The ledger of s in m; a session with no entry yet starts as EmptyLedger.
At(m, s) == IF s \in DOMAIN m THEN m[s] ELSE EmptyLedger
Put(m, s, l) == [x \in DOMAIN m \cup {s} |-> IF x = s THEN l ELSE m[x]]

\* The model's ledgers after the line's op.
SpecAfter(line) ==
    LET m == AsLedgers(line.before)
        a == line.args
    IN CASE line.op = "acc" ->
              Put(m, line.s, LAccumulate(At(m, line.s), a.tok, a.cost, a.mode,
                                         Opt(a.uid, NoId)))
         [] line.op = "roll" ->
              Put(m, line.s, LRoll(m[line.s], Restored(a.restored)))
         [] line.op = "refine" ->
              IF line.s \in DOMAIN m
              THEN Put(m, line.s, LRefine(m[line.s], Restored(a.restored)))
              ELSE m
         [] line.op = "fork" ->
              Put(m, line.s, LFork(At(m, line.s)))

Agrees(line) ==
    LET spec == SpecAfter(line)
        code == AsLedgers(line.after)
    IN /\ spec = code
       \* The lifetime operator on the ledgers the code wrote.
       /\ LLifetime(code) = line.lifetime

TraceInit == k \in 1..Len(Lines)
TraceSpec == TraceInit /\ [][FALSE]_k

TraceAgrees ==
    \/ Agrees(Lines[k])
    \/ /\ PrintT(<<"line", k, Lines[k],
                   "model after", SpecAfter(Lines[k]),
                   "model lifetime", LLifetime(AsLedgers(Lines[k].after))>>)
       /\ FALSE
=============================================================================
