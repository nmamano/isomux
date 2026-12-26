------------------------------- MODULE Seats -------------------------------
(***************************************************************************)
(* Two revives at once, and a spawn, a kill, a move, a rename or a closed  *)
(* room while a revive waits (formal/lifecycle/README.md, "Seats"). The    *)
(* manager of the agents has their own OS user, so a revive checks, waits  *)
(* while that user's runner looks at the folder, and then joins. A kill    *)
(* takes the agent out of the office and then waits for its old session.   *)
(* Lifecycle.tla takes a revive and a kill as one step each.               *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

\* BEGIN CONFORMANCE
\* What revive() (server/agent-manager.ts) reads again after the wait, with
\* no wait before the join: the agent is not alive, its history entry is the
\* one the look used, its manager's home too, its last room exists, the
\* target room exists, the desk is free, no live agent has its name.
JOIN_CHECKS == {
    "alive", "entry", "home", "lastRoom", "room", "desk", "name"
}
\* What it waits for before those checks: the end of a kill of the agent that
\* is still under way, its events and the removal of its key files included.
JOIN_WAITS == {"kill"}
\* END CONFORMANCE

CONSTANTS
    Bugs,        \* entries of JOIN_CHECKS and JOIN_WAITS taken out (README)
    MaxSteps     \* bounds a behaviour

Agents == {"a", "b", "c"}   \* a and b start killed, c is a spawn slot
Names == {"n1", "n2"}
Slots == {1, 2}             \* the revives under way
RoomList == <<"r1", "r2">>  \* the rooms at the start, in order
AllRooms == {"r1", "r2"}
Desks == {1, 2}
Any == 0                    \* no desk named: the first free one
NoLook == [on |-> FALSE]

Checked(f) == f \in JOIN_CHECKS /\ f \notin Bugs
Awaited(f) == f \in JOIN_WAITS /\ f \notin Bugs

VARIABLES
    st,      \* agent -> "unborn" | "live" | "killed"
    nm,      \* agent -> name
    room,    \* agent -> room; the last room of a killed agent
    desk,    \* agent -> desk; 1 when not live
    dir,     \* agent -> its folder; the history entry's when killed
    open,    \* agent -> its open engine sessions
    ending,  \* agent -> its old sessions that a kill under way waits for
    shown,   \* agent -> an open browser shows it live
    keys,    \* agent -> its key files are there
    home,    \* the home of the agents' OS user
    rooms,   \* the rooms, in order
    look,    \* slot -> a revive that waits, or NoLook
    ev,      \* the last step, for the properties
    steps

kills == <<ending, shown, keys>>
vars == <<st, nm, room, desk, dir, open, kills, home, rooms, look, ev, steps>>

Live(x) == st[x] = "live"
Exists(r) == \E i \in 1..Len(rooms) : rooms[i] = r
IndexOf(r) == CHOOSE i \in 1..Len(rooms) : rooms[i] = r
Taken(r) == {desk[x] : x \in {y \in Agents : Live(y) /\ room[y] = r}}
NameFree(n) == \A x \in Agents : Live(x) => nm[x] # n
\* The history entry of x. A live agent's entry has no killedAt.
Entry(x) == [dir |-> dir[x], last |-> room[x], killed |-> ~Live(x)]

\* The desk that a request for `want` gets in room r, or Any when none is.
Seat(r, want) ==
    LET free == Desks \ Taken(r)
    IN IF want # Any THEN IF want \in free THEN want ELSE Any
       ELSE IF free = {} THEN Any
       ELSE CHOOSE d \in free : \A e \in free : d <= e

\* The first check a revive of x fails, over the checks that `on` keeps.
Refusal(x, r, want, entry, h, on(_)) ==
    CASE on("alive") /\ Live(x) -> "alive"
      [] on("entry") /\ Entry(x) # entry -> "entry"
      [] on("home") /\ home # h -> "home"
      [] on("lastRoom") /\ ~Exists(room[x]) -> "lastRoom"
      [] on("room") /\ ~Exists(r) -> "room"
      [] on("desk") /\ Exists(r) /\ Seat(r, want) = Any -> "desk"
      [] on("name") /\ ~NameFree(nm[x]) -> "name"
      [] OTHER -> "none"

\* ---------------------------------------------------------------------------
\* Steps

Step == steps < MaxSteps /\ steps' = steps + 1

\* A revive's checks before the wait. They all run. The route's checks of the
\* caller (the target room, reviveLastRoomAccess) are for these two rooms.
Begin(q, x, r, want) ==
    /\ Step /\ ~look[q].on /\ st[x] = "killed"
    /\ q = 2 => look[1].on   \* the slots are alike: take the first free one
    /\ Refusal(x, r, want, Entry(x), home, LAMBDA f : TRUE) = "none"
    /\ look' = [look EXCEPT ![q] =
          [on |-> TRUE, x |-> x, r |-> r, want |-> want,
           idx |-> IndexOf(r), desk |-> Seat(r, want),
           entry |-> Entry(x), home |-> home, inKill |-> ending[x] > 0]]
    /\ ev' = [kind |-> "begin"]
    /\ UNCHANGED <<st, nm, room, desk, dir, open, kills, home, rooms>>

\* The runner has looked at the folder, and no kill of the agent is under way:
\* the checks again, and the join, in one step. A check that is not run again
\* leaves what the first one found: the room's place in the list
\* (restoreOrReviveAgent takes the first room when the list is shorter now)
\* and the desk.
End(q) ==
    /\ Step /\ look[q].on
    /\ Awaited("kill") => ending[look[q].x] = 0
    /\ LET l == look[q]
           x == l.x
           no == Refusal(x, l.r, l.want, l.entry, l.home, Checked)
           i == IF Checked("room") THEN IndexOf(l.r) ELSE l.idx
           r == IF i <= Len(rooms) THEN rooms[i] ELSE rooms[1]
       IN IF no # "none"
          THEN /\ ev' = [kind |-> "refuse", why |-> no]
               /\ UNCHANGED <<st, room, desk, open, shown, keys>>
          ELSE /\ st' = [st EXCEPT ![x] = "live"]
               /\ room' = [room EXCEPT ![x] = r]
               /\ desk' = [desk EXCEPT ![x] =
                             IF Checked("desk") THEN Seat(l.r, l.want) ELSE l.desk]
               /\ open' = [open EXCEPT ![x] = @ + 1]
               /\ shown' = [shown EXCEPT ![x] = TRUE]
               /\ keys' = [keys EXCEPT ![x] = TRUE]
               /\ ev' = [kind |-> "join", x |-> x, asked |-> l.r,
                         looked |-> <<l.entry.dir, l.home>>,
                         now |-> <<dir[x], home>>,
                         otherSeat |-> desk'[x] # l.desk,
                         inKill |-> l.inKill,
                         allowed |-> l.entry.last = room[x],
                         lastExists |-> Exists(room[x])]
    /\ look' = [look EXCEPT ![q] = NoLook]
    /\ UNCHANGED <<nm, dir, ending, home, rooms>>

\* A spawn's checks and join are one step (its own wait comes before both).
Spawn(n, r, want) ==
    /\ Step /\ st["c"] = "unborn" /\ NameFree(n) /\ Exists(r) /\ Seat(r, want) # Any
    /\ st' = [st EXCEPT !["c"] = "live"]
    /\ nm' = [nm EXCEPT !["c"] = n]
    /\ room' = [room EXCEPT !["c"] = r]
    /\ desk' = [desk EXCEPT !["c"] = Seat(r, want)]
    /\ open' = [open EXCEPT !["c"] = 1]
    /\ shown' = [shown EXCEPT !["c"] = TRUE]
    /\ keys' = [keys EXCEPT !["c"] = TRUE]
    /\ ev' = [kind |-> "spawn"]
    /\ UNCHANGED <<dir, ending, home, rooms, look>>

\* A kill takes the agent out of the office at once and closes its sessions
\* (hostWork.endCurrent), which can end later. The browsers still show it.
Kill(x) ==
    /\ Step /\ Live(x)
    /\ st' = [st EXCEPT ![x] = "killed"]
    /\ open' = [open EXCEPT ![x] = 0]
    /\ ending' = [ending EXCEPT ![x] = @ + open[x]]
    /\ desk' = [desk EXCEPT ![x] = 1]
    /\ ev' = [kind |-> "kill"]
    /\ UNCHANGED <<nm, room, dir, shown, keys, home, rooms, look>>

\* The old sessions have ended: the browsers hear agent_removed and
\* killed_agent_added, and the key files go.
KillEnd(x) ==
    /\ Step /\ ending[x] > 0
    /\ ending' = [ending EXCEPT ![x] = 0]
    /\ shown' = [shown EXCEPT ![x] = FALSE]
    /\ keys' = [keys EXCEPT ![x] = FALSE]
    /\ ev' = [kind |-> "killEnd"]
    /\ UNCHANGED <<st, nm, room, desk, dir, open, home, rooms, look>>

Move(x, r, want) ==
    /\ Step /\ Live(x) /\ room[x] # r /\ Exists(r) /\ Seat(r, want) # Any
    /\ room' = [room EXCEPT ![x] = r]
    /\ desk' = [desk EXCEPT ![x] = Seat(r, want)]
    /\ ev' = [kind |-> "move"]
    /\ UNCHANGED <<st, nm, dir, open, kills, home, rooms, look>>

Rename(x, n) ==
    /\ Step /\ Live(x) /\ NameFree(n)
    /\ nm' = [nm EXCEPT ![x] = n]
    /\ ev' = [kind |-> "rename"]
    /\ UNCHANGED <<st, room, desk, dir, open, kills, home, rooms, look>>

\* A member edits the folder of a live agent. No killed agent's entry changes
\* here: reassignKilledAgents passes none of a member with their own OS user
\* to another member (sameAgentHost).
Edit(x) ==
    /\ Step /\ Live(x) /\ dir[x] = "d1"
    /\ dir' = [dir EXCEPT ![x] = "d2"]
    /\ ev' = [kind |-> "edit"]
    /\ UNCHANGED <<st, nm, room, desk, open, kills, home, rooms, look>>

\* The agents pass to another OS user, with another home.
NewHome ==
    /\ Step /\ home = "h1" /\ home' = "h2"
    /\ ev' = [kind |-> "newHome"]
    /\ UNCHANGED <<st, nm, room, desk, dir, open, kills, rooms, look>>

\* A room with no live agent closes; one room always stays.
CloseRoom(r) ==
    /\ Step /\ Exists(r) /\ Len(rooms) > 1 /\ Taken(r) = {}
    /\ rooms' = SelectSeq(rooms, LAMBDA s : s # r)
    /\ ev' = [kind |-> "closeRoom"]
    /\ UNCHANGED <<st, nm, room, desk, dir, open, kills, home, look>>

\* ---------------------------------------------------------------------------

Wants == {Any, 1}

Init ==
    /\ st = [x \in Agents |-> IF x = "c" THEN "unborn" ELSE "killed"]
    /\ \E n \in Names : nm = [x \in Agents |-> IF x = "b" THEN n ELSE "n1"]
    /\ room = [x \in Agents |-> RoomList[1]]
    /\ desk = [x \in Agents |-> 1]
    /\ dir = [x \in Agents |-> "d1"]
    /\ open = [x \in Agents |-> 0]
    /\ ending = [x \in Agents |-> 0]
    /\ shown = [x \in Agents |-> FALSE]
    /\ keys = [x \in Agents |-> FALSE]
    /\ home = "h1"
    /\ rooms = RoomList
    /\ look = [q \in Slots |-> NoLook]
    /\ ev = [kind |-> "none"]
    /\ steps = 0

Next ==
    \/ \E q \in Slots, x \in Agents, r \in AllRooms, w \in Wants : Begin(q, x, r, w)
    \/ \E q \in Slots : End(q)
    \/ \E n \in Names, r \in AllRooms, w \in Wants : Spawn(n, r, w)
    \/ \E x \in Agents : Kill(x) \/ KillEnd(x) \/ Edit(x)
    \/ \E x \in Agents, r \in AllRooms, w \in Wants : Move(x, r, w)
    \/ \E x \in Agents, n \in Names : Rename(x, n)
    \/ NewHome
    \/ \E r \in AllRooms : CloseRoom(r)

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties

TypeOK ==
    /\ st \in [Agents -> {"unborn", "live", "killed"}]
    /\ nm \in [Agents -> Names]
    /\ room \in [Agents -> AllRooms]
    /\ desk \in [Agents -> Desks]
    /\ ending \in [Agents -> Nat]
    /\ shown \in [Agents -> BOOLEAN]
    /\ keys \in [Agents -> BOOLEAN]

\* An agent has at most one engine session, the old one that a kill still
\* waits for included. An agent that is not live has no other one.
OneSession == \A x \in Agents :
    /\ open[x] + ending[x] <= 1
    /\ ~Live(x) => open[x] = 0
\* The browsers show a live agent as live, and any other agent as not live as
\* soon as no kill of it is under way.
ShownRight == \A x \in Agents :
    /\ Live(x) => shown[x]
    /\ ~Live(x) /\ ending[x] = 0 => ~shown[x]
\* A live agent has the key files that its start wrote.
KeysStay == \A x \in Agents : Live(x) => keys[x]
OneAtADesk == \A x, y \in Agents :
    x # y /\ Live(x) /\ Live(y) => <<room[x], desk[x]>> # <<room[y], desk[y]>>
OneName == \A x, y \in Agents : x # y /\ Live(x) /\ Live(y) => nm[x] # nm[y]
\* A revive lands in the room its caller asked for and was checked for.
LandsWhereAsked == ev.kind = "join" => room[ev.x] = ev.asked
\* The folder looked at is the one in the entry at the join, with the home of
\* that moment.
FolderLookedFor == ev.kind = "join" => ev.looked = ev.now
\* The last room at the join is the one the caller was checked for, and it
\* exists.
LastRoomAllowed == ev.kind = "join" => ev.allowed /\ ev.lastExists

\* ---------------------------------------------------------------------------
\* Witnesses: each must be reachable (check.sh expects each violated).

Refused(why) == ev.kind = "refuse" /\ ev.why = why
W_Join == ev.kind # "join"
\* A revive that named no desk got another one than its first check found.
W_OtherSeat == ~(ev.kind = "join" /\ ev.otherSeat)
\* A revive that began during a kill of its agent joins.
W_JoinAfterKill == ~(ev.kind = "join" /\ ev.inKill)
W_RefuseAlive == ~Refused("alive")
W_RefuseEntry == ~Refused("entry")
W_RefuseHome == ~Refused("home")
W_RefuseLastRoom == ~Refused("lastRoom")
W_RefuseRoom == ~Refused("room")
W_RefuseDesk == ~Refused("desk")
W_RefuseName == ~Refused("name")

=============================================================================
