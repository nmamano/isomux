---------------------------------- MODULE MC ----------------------------------
(* Values for the models: two tasks, or one to three tasks and the         *)
(* Sign-off changes task.                                                  *)
EXTENDS PushGate, TLC

MCOne == {"a"}
MCTwo == {"a", "b"}
MCEdits == {"a", "e"}
MCThree == {"a", "b", "e"}
MCFour == {"a", "b", "c", "e"}

\* MCLateEdits: main has b's merge, and the candidate has a's fix, then what
\* the Sign-off changes task adds. The orders left out keep it small.
MCEditsOrder ==
    /\ main /= <<>> => main[1].t = "b"
    /\ late /= <<>> => late[1].t = "a"
    /\ \A i \in 2..Len(late) : late[i].t = "e"

===============================================================================
