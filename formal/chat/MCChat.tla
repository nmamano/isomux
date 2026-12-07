-------------------------------- MODULE MCChat --------------------------------
(* Values for the chat model: office owner o (the heir), m (an owner at   *)
(* the start), member v; agents a (m's, r1, Standard) and b (v's, r2,     *)
(* Privileged); the lobby and two rooms.                                   *)
EXTENDS Chat, TLC

MCMembers == {"o", "m", "v"}
MCAgents == {"a", "b"}
MCRooms == {"lobby", "r1", "r2"}
MCPacks == {<<"full", "full">>, <<"read", "read">>, <<"write", "none">>,
            <<"none", "write">>}
===============================================================================
