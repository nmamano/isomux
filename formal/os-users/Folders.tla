------------------------------ MODULE Folders ------------------------------
(***************************************************************************)
(* The folder of what runs as the office user (internal-docs/               *)
(* member-os-user-design.md 2.3, 2.4 and 3.2): one agent, and one app or    *)
(* schedule. The owner of a folder can change what is in it, so nothing     *)
(* that runs as the office user may have a folder of another member's OS    *)
(* user (server/office-folder-rule.ts). The rule is asked at each change    *)
(* that puts the agent or the record on the office user, at a resume of an  *)
(* old conversation and at a follow-up into an ended run of a schedule,     *)
(* never at a start. A folder that a person chooses by hand and the folder  *)
(* of an ended run are outside the model.                                   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Members,     \* "mA", "mB" and "mH", the office owner who takes what a removed member leaves
    Heir,
    MemberUids,  \* the OS users
    InitUid,     \* [Members -> MemberUids \cup {"O"}]: who starts on which OS user
    MayOn,       \* pairs <<uid, member>>: the enables that may run
    MayOff,      \* members whose disable may run
    Adopted,     \* OS users that a disable does not lock (a person's own account)
    Open,        \* folders that every host can enter
    InitFolder,  \* the folder of mA's agent and record at the start
    Asks,        \* the changes that ask the rule: subset of AllAsks
    Reads,       \* "ties" (the code), "records" (only the members of today) or "old" (only the old manager)
    MayBreak,    \* the tie file may become unreadable
    FailClosed   \* an unreadable tie file takes the folder

\* "O" is the office user, as a host and as the owner of a folder.
Hosts == MemberUids \cup {"O"}
AllAsks == {"move", "onehost", "off", "revive", "heir", "back", "resume"}
ASSUME Asks \subseteq AllAsks /\ Reads \in {"ties", "records", "old"}

VARIABLES
    rec,     \* member-os-users.json: the OS user of each member, or "O"
    gone,    \* removed members
    ties,    \* member-os-uid-ties.json: pairs <<uid, member>>
    tiesOk,  \* the tie file can be read
    ran,     \* history: every pair <<uid, member>> that a record ever had
    agent,   \* [mgr, folder, live, past, from]: past = the folders of its old conversations
    item     \* [kind, owner, folder, made, from]: made = the agent made it, from = the removed member it came from

vars == <<rec, gone, ties, tiesOk, ran, agent, item>>

(***************************************************************************)
(* The rule.                                                               *)
(***************************************************************************)
\* memberOsUidTies: the records that name a uid now win for it.
Rows(r) == {<<r[m], m>> : m \in {x \in Members : r[x] # "O"}}
           \cup {t \in ties : \A m \in Members : r[m] # t[1]}

\* f may not stay the folder of something of `to` on the office user, by
\* the records r. `from` is the old manager, which only the old rule reads.
ForeignIn(r, f, from, to) ==
    LET Now == \E m \in Members \ {to} : f # "O" /\ r[m] = f
    IN CASE Reads = "old" -> f # "O" /\ r[from] = f
         [] Reads = "records" -> Now
         [] OTHER -> IF tiesOk THEN \E t \in Rows(r) : t[1] = f /\ t[2] # to
                     ELSE FailClosed \/ Now
Foreign(f, from, to) == ForeignIn(rec, f, from, to)

Enter(f, host) == f = host \/ f \in Open

\* The folder of something of `from` after it goes to `to`.
Goes(f, from, to) ==
    IF rec[from] = "O" /\ rec[to] = "O"
    THEN IF "onehost" \in Asks /\ Foreign(f, from, to) THEN "O" ELSE f
    ELSE IF ~Enter(f, rec[to]) THEN rec[to]
    ELSE IF rec[to] = "O" /\ "move" \in Asks /\ Foreign(f, from, to) THEN "O"
    ELSE f

\* The folder of a record with no live agent that goes to `to`, as `ask`.
Passes(ask, f, from, to) ==
    IF rec[from] # rec[to] \/ rec[to] # "O" THEN rec[to]
    ELSE IF ask \in Asks /\ Foreign(f, from, to) THEN "O" ELSE f

(***************************************************************************)
(* Steps.                                                                  *)
(***************************************************************************)
Init ==
    /\ rec = InitUid
    /\ gone = {}
    /\ ties = {<<InitUid[m], m>> : m \in {x \in Members : InitUid[x] # "O"}}
    /\ tiesOk = TRUE
    /\ ran = ties
    /\ agent = [mgr |-> "mA", folder |-> InitFolder, live |-> TRUE, past |-> {InitFolder}, from |-> "none"]
    /\ item \in [kind : {"app", "schedule"}, owner : {"mA"}, folder : {InitFolder},
                 made : BOOLEAN, from : {"none"}]

At(a, f) == [a EXCEPT !.folder = f, !.past = @ \cup {f}]

\* The agent goes from its manager to `to`, with the record that it made.
\* An app that does not fit stays; a schedule gets the agent's folder.
AgentTo(to) ==
    LET from == agent.mgr
        f == Goes(agent.folder, from, to)
        g == Goes(item.folder, from, to)
        moves == item.made /\ item.owner = from
    IN /\ agent' = [At(agent, f) EXCEPT !.mgr = to]
       /\ item' = IF ~moves THEN item
                  ELSE IF g = item.folder THEN [item EXCEPT !.owner = to]
                  ELSE IF item.kind = "app" THEN item
                  ELSE [item EXCEPT !.owner = to, !.folder = f]

\* moveAgentHost, or transferAgentManager on the office's host.
Move(to) ==
    /\ agent.live /\ to # agent.mgr
    /\ to \notin gone /\ agent.mgr \notin gone
    /\ AgentTo(to)
    /\ UNCHANGED <<rec, gone, ties, tiesOk, ran>>

\* recordMemberOsUser: writeTie writes the row of the uid again from the
\* records that name it now and the new member, and refuses a broken file.
SwitchOn(u, m) ==
    /\ <<u, m>> \in MayOn /\ rec[m] = "O" /\ m \notin gone /\ tiesOk
    /\ rec' = [rec EXCEPT ![m] = u]
    /\ ties' = {t \in ties : t[1] # u} \cup {<<u, x>> : x \in {y \in Members : rec[y] = u} \cup {m}}
    /\ ran' = ran \cup {<<u, m>>}
    /\ UNCHANGED <<gone, tiesOk, agent, item>>

\* forgetMemberOsUser, then in the same step the folders of what the member
\* has. The rule reads the records without the member's own.
SwitchOff(m) ==
    /\ m \in MayOff /\ rec[m] # "O"
    /\ rec' = [rec EXCEPT ![m] = "O"]
    /\ LET Takes(f) == "off" \in Asks /\ ForeignIn(rec', f, m, m)
       IN /\ agent' = IF agent.live /\ agent.mgr = m /\ Takes(agent.folder)
                      THEN At(agent, "O") ELSE agent
          /\ item' = IF item.owner = m /\ Takes(item.folder)
                     THEN [item EXCEPT !.folder = "O"] ELSE item
    /\ UNCHANGED <<gone, ties, tiesOk, ran>>

Kill ==
    /\ agent.live
    /\ agent' = [agent EXCEPT !.live = FALSE]
    /\ UNCHANGED <<rec, gone, ties, tiesOk, ran, item>>

\* reviveFolder, then the rule in the step that puts the agent back.
Revive ==
    /\ ~agent.live
    /\ LET host == rec[agent.mgr]
           f == IF ~Enter(agent.folder, host) THEN host
                ELSE IF host = "O" /\ "revive" \in Asks /\ Foreign(agent.folder, agent.mgr, agent.mgr)
                THEN "O" ELSE agent.folder
       IN agent' = [At(agent, f) EXCEPT !.live = TRUE]
    /\ UNCHANGED <<rec, gone, ties, tiesOk, ran, item>>

\* applySessionCwdForResume: an old conversation brings its folder back.
Resume(f) ==
    /\ agent.live /\ f \in agent.past /\ f # agent.folder
    /\ Enter(f, rec[agent.mgr])
    /\ ~(rec[agent.mgr] = "O" /\ "resume" \in Asks /\ Foreign(f, agent.mgr, agent.mgr))
    /\ agent' = [agent EXCEPT !.folder = f]
    /\ UNCHANGED <<rec, gone, ties, tiesOk, ran, item>>

\* A removal: a live agent moves to the heir, a killed one only on one host
\* (reassignKilledAgents asks nothing: the revive does), then the records.
Remove(m) ==
    /\ m # Heir /\ m \notin gone /\ rec[m] = "O"
    /\ gone' = gone \cup {m}
    /\ LET a == IF agent.mgr # m THEN agent
                ELSE IF agent.live
                THEN [At(agent, Goes(agent.folder, m, Heir)) EXCEPT !.mgr = Heir, !.from = m]
                ELSE IF rec[Heir] = "O" THEN [agent EXCEPT !.mgr = Heir, !.from = m]
                ELSE agent
           g == Goes(item.folder, m, Heir)
           withAgent == item.made /\ agent.live /\ agent.mgr = m
       IN /\ agent' = a
          /\ item' = IF item.owner # m THEN item
                     ELSE IF withAgent /\ g = item.folder
                     THEN [item EXCEPT !.owner = Heir, !.from = m]
                     ELSE IF withAgent /\ item.kind = "schedule"
                     THEN [item EXCEPT !.owner = Heir, !.from = m, !.folder = a.folder]
                     ELSE [item EXCEPT !.owner = Heir, !.from = m,
                                       !.folder = Passes("heir", @, m, Heir)]
    /\ UNCHANGED <<rec, ties, tiesOk, ran>>

\* A restore gives back what the heir still has.
Restore(m) ==
    /\ m \in gone
    /\ gone' = gone \ {m}
    /\ LET back == agent.from = m /\ agent.mgr = Heir
       IN agent' = IF ~back THEN agent
                   ELSE IF agent.live
                   THEN [At(agent, Goes(agent.folder, Heir, m)) EXCEPT !.mgr = m, !.from = "none"]
                   ELSE IF rec[Heir] = "O" THEN [agent EXCEPT !.mgr = m, !.from = "none"]
                   ELSE agent
    /\ item' = IF item.from = m /\ item.owner = Heir
               THEN [item EXCEPT !.owner = m, !.from = "none",
                                 !.folder = Passes("back", @, Heir, m)]
               ELSE item
    /\ UNCHANGED <<rec, ties, tiesOk, ran>>

BreakTies ==
    /\ MayBreak /\ tiesOk
    /\ tiesOk' = FALSE
    /\ UNCHANGED <<rec, gone, ties, ran, agent, item>>

Next ==
    \/ \E m \in Members : Move(m) \/ SwitchOff(m) \/ Remove(m) \/ Restore(m)
    \/ \E u \in MemberUids, m \in Members : SwitchOn(u, m)
    \/ \E f \in Hosts : Resume(f)
    \/ Kill \/ Revive \/ BreakTies

Spec == Init /\ [][Next]_vars

(***************************************************************************)
(* Properties. A folder is dangerous for a member's things when another    *)
(* member runs on its owner now, or ran on it and no disable locked it.     *)
(***************************************************************************)
Dangerous(f, m) ==
    \E x \in Members \ {m} : f # "O" /\ (rec[x] = f \/ (f \in Adopted /\ <<f, x>> \in ran))

AgentFolder == (agent.live /\ rec[agent.mgr] = "O") => ~Dangerous(agent.folder, agent.mgr)
ItemFolder == rec[item.owner] = "O" => ~Dangerous(item.folder, item.owner)
NoForeignFolder == AgentFolder /\ ItemFolder

(***************************************************************************)
(* Witnesses: each must be reachable, so each run must break it.           *)
(***************************************************************************)
\* The rule is not a refusal of everything: a switch-off keeps the folder
\* of the member's own OS user, and a move to a member keeps any folder.
W_FdKeepsOwn == ~(agent.live /\ rec["mA"] = "O" /\ <<"uA", "mA">> \in ran
                /\ agent.mgr = "mA" /\ agent.folder = "uA")
W_FdKeepsMember == ~(agent.live /\ agent.mgr = "mB" /\ rec["mB"] = "uB" /\ agent.folder = "uA")
W_FdAppStays == ~(item.kind = "app" /\ item.made /\ item.owner = "mA" /\ agent.mgr = "mH"
                /\ rec["mA"] = "O" /\ rec["mH"] = "O" /\ item.folder = "uA")
W_FdKilledPassed == ~(~agent.live /\ agent.from = "mA" /\ agent.folder = "uA")
W_FdHeirIsolated == ~(rec["mH"] = "uH" /\ item.from = "mA" /\ item.folder = "uH")
W_FdGivenBack == ~(item.owner = "mA" /\ item.from = "none" /\ agent.mgr = "mA" /\ agent.folder = "O")
W_FdBrokenTakes == ~(~tiesOk /\ agent.mgr = "mA" /\ rec["mA"] = "O" /\ agent.folder = "O")

(***************************************************************************)
(* Values for the .cfg files, which cannot hold a function or a pair.       *)
(***************************************************************************)
FdInitOwn == [m \in Members |-> CASE m = "mA" -> "uA" [] m = "mB" -> "uB" [] OTHER -> "O"]
FdInitShared == [m \in Members |-> IF m = "mH" THEN "O" ELSE "uA"]
FdInitNone == [m \in Members |-> "O"]
FdOnOwn == {<<"uA", "mA">>, <<"uB", "mB">>}
FdOnHeir == FdOnOwn \cup {<<"uH", "mH">>}
FdOnSharedA == {<<"uA", "mA">>}
FdOnShared == {<<"uA", "mA">>, <<"uA", "mB">>}
=============================================================================
