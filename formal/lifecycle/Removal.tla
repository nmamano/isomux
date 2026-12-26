------------------------------ MODULE Removal ------------------------------
(***************************************************************************)
(* The removal of a member step by step, with what the member, their       *)
(* agents and the owners write while it waits (formal/lifecycle/README.md, *)
(* "Removal"). Lifecycle.tla takes a removal as one step.                  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

\* BEGIN CONFORMANCE
\* The writes that can land after a wait, and that read the gate
\* (server/member-removal.ts) in the same synchronous step.
GATED_WRITES == {
    "create", "give", "giveBack", "update", "bot", "cred"
}
\* END CONFORMANCE

CONSTANTS
    Bugs,       \* guards taken out (README, "Teeth")
    MaxWaits    \* the writes that wait at once

Bug(b) == b \in Bugs

Targets == {"M", "H"}        \* the members a removal can name
Owners == <<"H", "O">>       \* the office owners, the oldest first
Members == {"M", "H", "O"}
None == "none"
Runs == {1, 2}               \* the removals under way
Recs == {1, 2}               \* records: an agent, a schedule, a webhook, an app
Creds == {"bot", "cred", "plain"}
\* What waits: a write for a member, admitted before. "give" is an owner who
\* gives the member an agent.
Waits == ({"create"} \X Targets) \cup ({"give", "update", "bot", "cred"} \X {"M"})

VARIABLES
    live,    \* member -> their record exists
    gate,    \* target -> [k: open | removing | removed, run, heir]
    run,     \* run -> [pc, u, heir]
    recs,    \* record -> [owner, on, made (by an agent), late]
    creds,   \* the credentials and settings of M that are stored
    wait,    \* the writes that wait
    passed,  \* the records in M's archive, with the heir who got them
    back,    \* the records a restore still has to give back
    ev

vars == <<live, gate, run, recs, creds, wait, passed, back, ev>>

Open == [k |-> "open", run |-> 0, heir |-> None]
Idle == [pc |-> "idle", u |-> None, heir |-> None]
Closed(u) == u \in Targets /\ gate[u].k # "open"

\* The gate at a write of kind `w` for member u.
MayWrite(w, u) ==
    \/ ~Closed(u)
    \/ Bug("noGate")
    \/ Bug("noGate_" \o w)

\* ---------------------------------------------------------------------------
\* Writes

\* The front door: a request of u is admitted, then waits.
Admit(w, u) ==
    /\ <<w, u>> \notin wait /\ live[u] /\ Cardinality(wait) < MaxWaits
    /\ w = "give" \/ ~Closed(u) \/ Bug("noDoor") \/ Bug("noGate")
    /\ wait' = wait \cup {<<w, u>>}
    /\ ev' = [kind |-> "admit"]
    /\ UNCHANGED <<live, gate, run, recs, creds, passed, back>>

\* A write with no wait (routes, variables, asks): only the front door stops
\* it.
Plain ==
    /\ live["M"] /\ "plain" \notin creds
    /\ ~Closed("M") \/ Bug("noDoor") \/ Bug("noGate")
    /\ creds' = creds \cup {"plain"}
    /\ ev' = [kind |-> "plain"]
    /\ UNCHANGED <<live, gate, run, recs, wait, passed, back>>

Refused(w) == [kind |-> "refusedWrite", w |-> w]

\* The wait ends: the write lands, or the gate refuses it.
Land(w, u) ==
    /\ <<w, u>> \in wait
    /\ wait' = wait \ {<<w, u>>}
    /\ IF ~MayWrite(w, u)
       THEN ev' = Refused(w) /\ UNCHANGED <<recs, creds>>
       ELSE CASE w \in {"create", "give"} ->
                   /\ recs[2].owner = None
                   /\ recs' = [recs EXCEPT ![2] =
                        [owner |-> u, on |-> TRUE, made |-> w = "create", late |-> FALSE]]
                   /\ ev' = [kind |-> "land", w |-> w]
                   /\ UNCHANGED creds
              [] w = "update" ->
                   \* authorizeAgain: the caller still owns the record.
                   /\ IF recs[1].owner = "M" \/ Bug("noAuthorizeAgain")
                      THEN /\ recs' = [recs EXCEPT ![1].on = TRUE, ![1].late = TRUE]
                           /\ ev' = [kind |-> "land", w |-> w]
                      ELSE recs' = recs /\ ev' = Refused("updateOfAnother")
                   /\ UNCHANGED creds
              [] OTHER ->
                   /\ creds' = creds \cup {w}
                   /\ ev' = [kind |-> "land", w |-> w]
                   /\ UNCHANGED recs
    /\ UNCHANGED <<live, gate, run, passed, back>>

\* ---------------------------------------------------------------------------
\* The removal (server/office-users-routes.ts, delete)

HeirFor(u) ==
    LET fit(o) == o # u /\ live[o] /\ (~Closed(o) \/ Bug("heirClosed"))
    IN IF fit(Owners[1]) THEN Owners[1] ELSE IF fit(Owners[2]) THEN Owners[2] ELSE None

IsHeir(u) == \E t \in Targets : gate[t].k = "removing" /\ gate[t].heir = u

\* The route reads the member, chooses the heir, closes the member, turns the
\* records off and lists them, with nothing of the member's landing in between.
\* A member who is closed, or the heir of a running removal: 409.
Begin(q, u) ==
    LET h == HeirFor(u)
        no == Closed(u) \/ (IsHeir(u) /\ ~Bug("heirRemovable")) \/ h = None
    IN /\ run[q].pc = "idle" /\ live[u]
       /\ q = 2 => run[1].pc # "idle"
       /\ IF no
          THEN /\ ev' = [kind |-> "refuse409"]
               /\ UNCHANGED <<gate, run, recs>>
          ELSE /\ run' = [run EXCEPT ![q] = [pc |-> "pass", u |-> u, heir |-> h]]
               /\ gate' = [gate EXCEPT ![u] = [k |-> "removing", run |-> q, heir |-> h]]
               /\ recs' = [r \in Recs |-> IF recs[r].owner = u
                             THEN [recs[r] EXCEPT !.on = FALSE, !.late = FALSE] ELSE recs[r]]
               /\ ev' = [kind |-> "begin"]
       /\ UNCHANGED <<live, creds, wait, passed, back>>

\* The records pass to the heir. One an agent made goes with the agent, with
\* no second turn-off; the member's own is turned off again.
Pass(q) ==
    LET u == run[q].u
        mine == {r \in Recs : recs[r].owner = u}
    IN /\ run[q].pc = "pass"
       /\ recs' = [r \in Recs |-> IF r \in mine
              THEN [recs[r] EXCEPT !.owner = run[q].heir,
                                   !.on = @ /\ recs[r].made,
                                   !.late = @ /\ recs[r].made]
              ELSE recs[r]]
       /\ passed' = IF u = "M" THEN {<<r, run[q].heir>> : r \in mine} ELSE passed
       /\ run' = [run EXCEPT ![q].pc = "clean"]
       /\ ev' = [kind |-> "pass"]
       /\ UNCHANGED <<live, gate, creds, wait, back>>

\* The bots, the secrets and the sign-ins go; more waits follow.
Clean(q) ==
    /\ run[q].pc = "clean"
    /\ creds' = IF run[q].u = "M" THEN {} ELSE creds
    /\ run' = [run EXCEPT ![q].pc = "delete"]
    /\ ev' = [kind |-> "clean"]
    /\ UNCHANGED <<live, gate, recs, wait, passed, back>>

\* The record goes and the gate says removed, in one step.
Delete(q) ==
    LET u == run[q].u
    IN /\ run[q].pc = "delete"
       /\ live' = [live EXCEPT ![u] = FALSE]
       /\ gate' = IF gate[u].run = q
                  THEN [gate EXCEPT ![u] = [k |-> "removed", run |-> q, heir |-> None]]
                  ELSE gate
       /\ run' = [run EXCEPT ![q].pc = "tail"]
       /\ ev' = [kind |-> "delete", u |-> u]
       /\ UNCHANGED <<recs, creds, wait, passed, back>>

\* A host move, a lost right or a throw ends the removal before the record
\* goes.
Refuse(q) ==
    /\ run[q].pc \in {"pass", "clean", "delete"}
    /\ gate' = IF gate[run[q].u].run = q /\ ~Bug("noReopen")
               THEN [gate EXCEPT ![run[q].u] = Open] ELSE gate
    /\ run' = [run EXCEPT ![q] = Idle]
    /\ ev' = [kind |-> "refuse"]
    /\ UNCHANGED <<live, recs, creds, wait, passed, back>>

\* The tail waited (secrets, sessions, invites), then the finally: it changes
\* the gate only while it is still "removing" for this run.
Finish(q) ==
    /\ run[q].pc = "tail"
    /\ gate' = IF Bug("blindFinally")
               THEN [gate EXCEPT ![run[q].u] = [k |-> "removed", run |-> q, heir |-> None]]
               ELSE gate
    /\ run' = [run EXCEPT ![q] = Idle]
    /\ ev' = [kind |-> "finish"]
    /\ UNCHANGED <<live, recs, creds, wait, passed, back>>

\* ---------------------------------------------------------------------------
\* The restore of M

\* The record comes back and the gate opens, in one step.
Restore ==
    /\ ~live["M"]
    /\ live' = [live EXCEPT !["M"] = TRUE]
    /\ gate' = [gate EXCEPT !["M"] = Open]
    /\ back' = passed /\ passed' = {}
    /\ ev' = [kind |-> "restore"]
    /\ UNCHANGED <<run, recs, creds, wait>>

\* No seat, a name that is taken: nothing changes.
RestoreRefused ==
    /\ ~live["M"]
    /\ gate' = IF Bug("restoreOpensFirst") THEN [gate EXCEPT !["M"] = Open] ELSE gate
    /\ ev' = [kind |-> "restoreRefused"]
    /\ UNCHANGED <<live, run, recs, creds, wait, passed, back>>

\* After waits, each record the heir still owns comes back, turned off. M can
\* be under removal again.
GiveBack(r) ==
    /\ \E h \in Members : <<r, h>> \in back
    /\ back' = {b \in back : b[1] # r}
    /\ IF <<r, recs[r].owner>> \in back /\ MayWrite("giveBack", "M")
       THEN /\ recs' = [recs EXCEPT ![r].owner = "M", ![r].on = FALSE, ![r].late = FALSE]
            /\ ev' = [kind |-> "giveBack"]
       ELSE recs' = recs /\ ev' = [kind |-> "stayed"]
    /\ UNCHANGED <<live, gate, run, creds, wait, passed>>

\* The office restarts: nothing waits any more, and the gate is in memory.
Restart ==
    /\ gate' = [u \in Targets |-> Open]
    /\ run' = [q \in Runs |-> Idle]
    /\ wait' = {} /\ back' = {}
    /\ ev' = [kind |-> "restart"]
    /\ UNCHANGED <<live, recs, creds, passed>>

\* ---------------------------------------------------------------------------

Init ==
    /\ live = [u \in Members |-> TRUE]
    /\ gate = [u \in Targets |-> Open]
    /\ run = [q \in Runs |-> Idle]
    /\ \E m \in BOOLEAN :
         recs = [r \in Recs |-> IF r = 1
            THEN [owner |-> "M", on |-> TRUE, made |-> m, late |-> FALSE]
            ELSE [owner |-> None, on |-> FALSE, made |-> FALSE, late |-> FALSE]]
    /\ creds = {}
    /\ wait = {} /\ passed = {} /\ back = {}
    /\ ev = [kind |-> "none"]

Next ==
    \/ \E p \in Waits : Admit(p[1], p[2]) \/ Land(p[1], p[2])
    \/ Plain
    \/ \E q \in Runs, u \in Targets : Begin(q, u)
    \/ \E q \in Runs : Pass(q) \/ Clean(q) \/ Delete(q) \/ Refuse(q) \/ Finish(q)
    \/ Restore \/ RestoreRefused \/ Restart
    \/ \E r \in Recs : GiveBack(r)

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties

TypeOK ==
    /\ live \in [Members -> BOOLEAN]
    /\ \A u \in Targets : gate[u].k \in {"open", "removing", "removed"}
    /\ creds \subseteq Creds
    /\ wait \subseteq Waits

\* No record is owned by a member who is gone.
NoOrphan == \A r \in Recs : recs[r].owner # None => live[recs[r].owner]
\* No bot token, credential or setting of a member who is gone.
NoLeftCredential == ~live["M"] => creds = {}
\* A live member with no removal of theirs under way is open.
OpenAgain == \A u \in Targets :
    live[u] /\ (\A q \in Runs : run[q].u = u => run[q].pc = "tail")
        => gate[u].k = "open"
\* Nothing of the heir is on because of a late write of the member.
HeirNotOn == \A r \in Recs :
    recs[r].owner \in Members \ {"M"} => ~(recs[r].on /\ recs[r].late)

\* ---------------------------------------------------------------------------
\* Witnesses: each must be reachable (check.sh expects each violated).

W_Delete == ~(ev.kind = "delete" /\ ev.u = "M")
W_DeleteHeir == ~(ev.kind = "delete" /\ ev.u = "H")
W_Refuse == ev.kind # "refuse"
W_Refuse409 == ev.kind # "refuse409"
\* A restore while the removal's tail still runs.
W_RestoreInTail == ~(ev.kind = "restore" /\ \E q \in Runs : run[q].pc = "tail")
W_GiveBack == ev.kind # "giveBack"
W_Stayed == ~(ev.kind = "stayed" /\ gate["M"].k = "removing")
W_RefusedCreate == ev # Refused("create")
W_RefusedGive == ev # Refused("give")
W_RefusedUpdate == ev # Refused("update")
W_RefusedUpdateOfAnother == ev # Refused("updateOfAnother")
W_RefusedBot == ev # Refused("bot")
W_RefusedCred == ev # Refused("cred")
\* The refusal of a wait that ends after the record went.
W_RefusedAfterDelete == ~(ev = Refused("bot") /\ ~live["M"])
W_LandAfterRefuse == ~(ev.kind = "land" /\ gate["M"].k = "open" /\ recs[1].owner = "H")

=============================================================================
