-------------------------------- MODULE MCApps --------------------------------
(* Values for the apps model: office owner o, app owner m, visitor v;      *)
(* agents a (made the app), p (another agent of m), b (v's, in room r2).   *)
EXTENDS Apps, TLC

MCMembers == {"o", "m", "v"}
MCRooms == {"r1", "r2"}
===============================================================================
