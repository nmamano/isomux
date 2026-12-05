-------------------------------- MODULE MCSudo --------------------------------
(* Values for the sudo request models: one agent, the office owner "o" the *)
(* requests name and a member "x" who is no owner but knows the box        *)
(* password, two command texts and two request ids.                         *)
EXTENDS SudoRequests, TLC

MCAgents == {"a"}
MCMembers == {"o", "p", "x"}
MCOwners == {"o", "p"}
MCCmds == {"c1", "c2"}
MCReqIds == {1, 2}
===============================================================================
