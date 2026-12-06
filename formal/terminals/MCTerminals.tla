------------------------------ MODULE MCTerminals ------------------------------
(* Values for the terminals model: office owner o, member m, isolated     *)
(* member v; agents a (m's, room r1) and b (v's, room r2).                *)
EXTENDS Terminals, TLC

MCMembers == {"o", "m", "v"}
MCRooms == {"r1", "r2"}
===============================================================================
