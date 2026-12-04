---------------------------------- MODULE MC ----------------------------------
(* Values for the models: two messages, one of them an ask answer, and    *)
(* three session ids. MCUnsaved and MCNoTell have a third message.        *)
EXTENDS Turns, TLC

MCMsgs == {"m1", "m2"}
MCMsgs3 == {"m1", "m2", "m3"}
MCAskMsgs == {"m1"}
MCSids == {"s1", "s2", "s3"}
===============================================================================
