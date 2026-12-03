---------------------------------- MODULE MC ----------------------------------
(* Values for the models: two messages, one of them an ask answer, and    *)
(* three session ids.                                                     *)
EXTENDS Turns, TLC

MCMsgs == {"m1", "m2"}
MCAskMsgs == {"m1"}
MCSids == {"s1", "s2", "s3"}
===============================================================================
