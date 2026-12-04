---------------------------------- MODULE MC ----------------------------------
(* Values for the models: an owner "o", a member "m", a member "p" with the *)
(* Work with agents pack, and "n", a free slot for a member made in a run. *)
(* MCIsolated gives m its own OS user.                                       *)
EXTENDS Authority, TLC

MCMembers == {"o", "m", "p"}
MCMembersWithSlot == MCMembers \cup {"n"}
MCRooms == {"r1", "r2"}
Rec(on, role, rooms, pack) ==
    [on |-> on, signedIn |-> on, role |-> role, rooms |-> rooms, pack |-> pack,
     hadShell |-> FALSE, os |-> "office"]
MCInitMember ==
    [x \in Members |->
        CASE x = "o" -> Rec(TRUE, "owner", {}, None)
          [] x = "m" -> Rec(TRUE, "member", {"r1"}, None)
          [] x = "p" -> Rec(TRUE, "member", {"r1"}, "work")
          [] x = "n" -> Rec(FALSE, "member", {}, None)]
\* MCIsolated: m has an own OS user (member-os-users.ts).
MCInitMemberIsolated == [MCInitMember EXCEPT !["m"].os = "osm"]
MCSymmetry == Permutations(Agents)
===============================================================================
