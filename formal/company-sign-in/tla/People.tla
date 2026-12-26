------------------------------- MODULE People ------------------------------
(***************************************************************************)
(* Company sign-in, who a person is: people.tla.ts in TLA+, with the same  *)
(* steps and rules under the same names. Members are connected,            *)
(* disconnected, refused, removed and restored, and addresses change       *)
(* hands. Writes and checks are one step here; Check.tla takes them apart. *)
(* The decisions are in Rules.tla. "Ghost" marks what the steps write down *)
(* only for the rules. An account is <<issuer, person>>.                   *)
(***************************************************************************)
EXTENDS Rules, TLC

CONSTANTS
  MAX_STEPS,
  MAX_MADE,    \* members ever made, the first two included
  SEATS,
  AUTO,        \* members are made at the first sign-in
  AUTO_ENDS,   \* an owner turns that off
  CONNECTED,   \* Anna starts with their account
  SAME_NAME,   \* Nora has Anna's name
  OTHER_NAME,  \* Anna has another one at the provider
  NEW_ISSUER,  \* the company changes its provider
  ROLES,       \* an owner changes roles by hand
  REMOVALS,    \* delete, restore, the end of the 30 days
  TYPED        \* an owner adds a member with a typed address

VARIABLES
  steps, made,
  members,     \* a sequence: the first of two with one name counts
  mailbox,     \* at the provider: who holds each address
  issuer,
  records,     \* by member; None: no record
  tokens,      \* whose refresh token the office holds, by member
  sessions,    \* a set of [member, person]
  removed,     \* Removed members, for 30 days; a sequence
  purged,      \* accounts of removed members, after the 30 days
  seats,       \* first sign-ins that wait for the seat call; a sequence
  card,        \* the owners' card: [who, person]
  auto,
  \* Ghost: the last sign-in, or "Connect to Anna" on the owners' card; None
  \* after any other step.
  last,
  holds,       \* Ghost: the account of each member, by what was done
  out,         \* Ghost: refused by the provider, no sign-in or mark since
  mustSignIn,  \* Ghost: must sign in at the provider before anything opens
  banned,      \* Ghost: accounts of whom an owner removed, let in by none
  had          \* Ghost: every <<member, account>> that ever was

vars == <<steps, made, members, mailbox, issuer, records, tokens, sessions,
          removed, purged, seats, card, auto, last, holds, out, mustSignIn,
          banned, had>>

Persons == {"olga", "anna", "nora", "mallory"}
Addresses == {"olga@", "anna@"}
\* m0 is Olga, an owner; m1 is Anna. The others are made on the way.
Ids == {"m0", "m1", "m2", "m3"}
NextId == "m" \o ToString(made)
Nobody == [id \in Ids |-> None]

AccountOf(person) == <<issuer, person>>
NameOf(person) ==
  CASE person = "nora" /\ SAME_NAME -> "anna"
    [] person = "anna" /\ OTHER_NAME -> "ann"
    [] OTHER -> person

OfficeRules ==
  [on |-> TRUE, onlyCompany |-> FALSE, issuer |-> issuer, clientKey |-> issuer,
   allowedGroups |-> None, ownersGroup |-> None, autoMembers |-> auto]

\* A seat is [person, address]: the address only when the provider calls it
\* verified, else None.
SeatWho(seat) ==
  WhoIs(AccountOf(seat.person), issuer, seat.address, NameOf(seat.person),
        members, removed, records, purged)
Standing(id) ==
  StandingOf(records[id],
    IF tokens[id] = None THEN None
    ELSE [token |-> "t", account |-> tokens[id], clientKey |-> issuer],
    OfficeRules, FALSE, 1)
IsMember(id) == InOffice(members, id)
Room == Len(members) < SEATS /\ made < MAX_MADE
Without(seq, id) == SelectSeq(seq, LAMBDA m : m.id # id)

Init ==
  /\ steps = 0
  /\ made = 2
  /\ members = <<[id |-> "m0", role |-> "owner", nameKey |-> "olga",
                  emailKey |-> "olga@"],
                 [id |-> "m1", role |-> "member", nameKey |-> "anna",
                  emailKey |-> "anna@"]>>
  /\ mailbox = [a \in Addresses |-> IF a = "olga@" THEN "olga" ELSE "anna"]
  /\ issuer = "one"
  /\ records = IF CONNECTED
               THEN [Nobody EXCEPT !["m1"] =
                       AfterSignIn(None, <<"one", "anna">>, "one", 1)]
               ELSE Nobody
  /\ tokens = IF CONNECTED
              THEN [Nobody EXCEPT !["m1"] = <<"one", "anna">>] ELSE Nobody
  /\ sessions = {}
  /\ removed = <<>>
  /\ purged = {}
  /\ seats = <<>>
  /\ card = None
  /\ auto = AUTO
  /\ last = None
  /\ holds = tokens
  /\ out = {}
  /\ mustSignIn = {}
  /\ banned = {}
  /\ had = IF CONNECTED THEN {<<"m1", <<"one", "anna">>>>} ELSE {}

(***************************************************************************)
(* Parts of the steps                                                      *)
(***************************************************************************)

\* Every step counts, and forgets the last sign-in unless it is one itself.
Step == steps < MAX_STEPS /\ steps' = steps + 1
Plain == Step /\ last' = None

Hold(id, account) ==
  /\ holds' = [holds EXCEPT ![id] = account]
  /\ had' = IF account = None THEN had ELSE had \cup {<<id, account>>}

SaveSignIn(id, person) ==
  LET account == AccountOf(person) IN
  /\ tokens' = [tokens EXCEPT ![id] = account]
  /\ records' =
       IF Bug("signInKeepsOldAccount") /\ HasAccount(records[id])
       THEN records
       ELSE [records EXCEPT ![id] = AfterSignIn(@, account, issuer, 1)]
  /\ Hold(id, account)
  /\ out' = out \ {id}
  /\ mustSignIn' = mustSignIn \ {id}

Last(what, person, id) ==
  [what |-> what, person |-> person, member |-> id,
   before |-> MemberOf(members, id), exempt |-> Exempt(records[id]),
   held |-> holds[id], out |-> id \in out]

SignInAs(id, person, what) ==
  /\ last' = Last(IF holds[id] = AccountOf(person) THEN "account" ELSE what,
                  person, id)
  /\ SaveSignIn(id, person)
  /\ sessions' = sessions \cup {[member |-> id, person |-> person]}

\* A new member: the next id, at the end of the list.
Make(person, emailKey) ==
  /\ made' = made + 1
  /\ members' = Append(members, [id |-> NextId, role |-> "member",
                                 nameKey |-> NameOf(person),
                                 emailKey |-> emailKey])

(***************************************************************************)
(* Sign-ins                                                                *)
(***************************************************************************)

\* A person signs in at the provider. They can write any address there; the
\* provider calls it verified only when it is theirs, and the office drops any
\* other ("none").
signIn(person, verified) ==
  LET seat == [person |-> person,
               address |-> IF verified = "none" THEN None ELSE verified]
      found == SeatWho(seat)
      result == SettleCallback("sign-in", issuer, issuer,
                               EntryOf({}, OfficeRules), found, None)
      make == DecideNewcomer(found, OfficeRules) = "make"
  IN
  /\ verified # "none" => mailbox[verified] = person
  /\ Step
  /\ \/ /\ result.do = "sign-in"
        /\ SignInAs(result.member, person, "email")
        /\ UNCHANGED <<seats, card>>
     \/ /\ result.do = "newcomer"
        /\ last' = None
        /\ seats' = IF make THEN Append(seats, seat) ELSE seats
        /\ card' = IF make THEN card ELSE [who |-> found, person |-> person]
        /\ UNCHANGED <<records, tokens, sessions, holds, out, mustSignIn, had>>
  /\ UNCHANGED <<made, members, mailbox, issuer, removed, purged, auto, banned>>

\* The seat call answers. The office decides again in the step that makes them.
seatAnswer(index, granted) ==
  /\ index \in DOMAIN seats
  /\ Step
  /\ LET seat == seats[index]
         found == IF Bug("seatDecidedOnce") THEN Who("new", None, None)
                  ELSE SeatWho(seat)
     IN
     /\ seats' = [i \in 1..(Len(seats) - 1) |->
                    IF i < index THEN seats[i] ELSE seats[i + 1]]
     /\ CASE ~granted \/ ~Room ->
               /\ last' = None
               /\ UNCHANGED <<made, members, records, tokens, sessions, card,
                              holds, out, mustSignIn, had>>
          [] granted /\ Room /\ found.kind = "member" ->
               /\ SignInAs(found.id, seat.person, "email")
               /\ UNCHANGED <<made, members, card>>
          [] /\ granted
             /\ Room
             /\ found.kind # "member"
             /\ DecideNewcomer(found, OfficeRules) # "make" ->
               /\ last' = None
               /\ card' = [who |-> found, person |-> seat.person]
               /\ UNCHANGED <<made, members, records, tokens, sessions, holds,
                              out, mustSignIn, had>>
          [] OTHER ->
               /\ SignInAs(NextId, seat.person, "make")
               /\ Make(seat.person, seat.address)
               /\ UNCHANGED card
  /\ UNCHANGED <<mailbox, issuer, removed, purged, auto, banned>>

\* A member who is signed in connects the account of the person at the browser.
connect(person, id) ==
  /\ [member |-> id, person |-> person] \in sessions
  /\ DecideConnect(AccountOf(person), issuer, EntryOf({}, OfficeRules), issuer,
                   issuer, SeatWho([person |-> person, address |-> None]),
                   IF Standing(id) = "open" THEN id ELSE None, records[id])
       = "ok"
  /\ Plain
  /\ SaveSignIn(id, person)
  /\ UNCHANGED <<made, members, mailbox, issuer, sessions, removed, purged,
                 seats, card, auto, banned>>

\* A link of the office: the member themself, with no account in the office.
useLink(id) ==
  LET session == [member |-> id,
                  person |-> IF id = "m0" THEN "olga" ELSE "anna"]
  IN
  /\ IsMember(id)
  /\ ~HasAccount(records[id])
  /\ Standing(id) = "open"
  /\ session \notin sessions
  /\ Plain
  /\ sessions' = sessions \cup {session}
  /\ UNCHANGED <<made, members, mailbox, issuer, records, tokens, removed,
                 purged, seats, card, auto, holds, out, mustSignIn, banned, had>>

(***************************************************************************)
(* At the provider                                                         *)
(***************************************************************************)

itMovesAddress ==
  /\ mailbox["anna@"] # "nora"
  /\ Plain
  /\ mailbox' = [mailbox EXCEPT !["anna@"] = "nora"]
  /\ UNCHANGED <<made, members, issuer, records, tokens, sessions, removed,
                 purged, seats, card, auto, holds, out, mustSignIn, banned, had>>

newIssuer ==
  /\ NEW_ISSUER
  /\ issuer = "one"
  /\ Plain
  /\ issuer' = "two"
  /\ UNCHANGED <<made, members, mailbox, records, tokens, sessions, removed,
                 purged, seats, card, auto, holds, out, mustSignIn, banned, had>>

\* The check's answer for a person who left.
checkRefuses(id) ==
  /\ HasAccount(records[id])
  /\ ~records[id].refused
  /\ records[id].issuer = issuer
  /\ IsMember(id)
  /\ tokens[id] # None
  /\ Plain
  /\ records' = [records EXCEPT ![id] = AfterRefusal(@)]
  /\ sessions' = {s \in sessions : s.member # id}
  /\ out' = out \cup {id}
  /\ UNCHANGED <<made, members, mailbox, issuer, tokens, removed, purged,
                 seats, card, auto, holds, mustSignIn, banned, had>>

(***************************************************************************)
(* An owner                                                                *)
(***************************************************************************)

disconnect(id) ==
  /\ HasAccount(records[id])
  /\ IsMember(id)
  /\ Plain
  /\ records' = [records EXCEPT ![id] =
                   IF Bug("disconnectEndsPause") THEN None
                   ELSE AfterDisconnect(@)]
  /\ tokens' = [tokens EXCEPT ![id] = None]
  /\ Hold(id, None)
  /\ mustSignIn' = mustSignIn \ {id}
  /\ UNCHANGED <<made, members, mailbox, issuer, sessions, removed, purged,
                 seats, card, auto, out, banned>>

revoke(id) ==
  /\ IsMember(id)
  /\ Plain
  /\ sessions' = {s \in sessions : s.member # id}
  /\ members' = [i \in DOMAIN members |->
                   IF members[i].id = id
                   THEN [members[i] EXCEPT !.emailKey = None] ELSE members[i]]
  /\ records' = [records EXCEPT ![id] = AfterDisconnect(@)]
  /\ tokens' = [tokens EXCEPT ![id] = None]
  /\ Hold(id, None)
  /\ mustSignIn' = mustSignIn \ {id}
  /\ UNCHANGED <<made, mailbox, issuer, removed, purged, seats, card, auto,
                 out, banned>>

exempt(id) ==
  /\ IsMember(id)
  /\ ~Exempt(records[id])
  /\ Plain
  /\ records' = [records EXCEPT ![id] = AfterExempt(@, 1)]
  /\ tokens' = [tokens EXCEPT ![id] = None]
  /\ Hold(id, None)
  /\ out' = out \ {id}
  /\ mustSignIn' = mustSignIn \ {id}
  /\ UNCHANGED <<made, members, mailbox, issuer, sessions, removed, purged,
                 seats, card, auto, banned>>

\* The card: connect the account to the member it names, or make a new member.
cardConnects ==
  /\ card # None
  /\ OwnerMayConnect(card.who, issuer, members, records)
  /\ LET id == card.who.id
         account == AccountOf(card.person)
     IN
     /\ \A m \in Ids : HasAccount(records[m]) => records[m].account # account
     /\ Step
     /\ last' = Last("card", card.person, id)
     /\ records' = [records EXCEPT ![id] = AfterOwnerConnects(@, account, issuer)]
     /\ tokens' = [tokens EXCEPT ![id] = None]
     /\ Hold(id, account)
     /\ mustSignIn' = mustSignIn \cup {id}
     /\ banned' = banned \ {account}
  /\ card' = None
  /\ UNCHANGED <<made, members, mailbox, issuer, sessions, removed, purged,
                 seats, auto, out>>

cardCreates ==
  /\ card # None
  /\ Room
  /\ LET account == AccountOf(card.person)
         holders == {id \in Ids : HasAccount(records[id])
                                    /\ records[id].account = account}
         id == NextId
     IN
     /\ \A holder \in holders : ~IsMember(holder)
     /\ Plain
     /\ Make(card.person, None)
     /\ records' =
          [m \in Ids |->
             CASE m = id -> AfterOwnerConnects(None, account, issuer)
               [] /\ m # id
                  /\ InOffice(removed, m)
                  /\ account \in AccountsOf(records[m]) ->
                    AfterAccountLeaves(records[m], account)
               [] OTHER -> records[m]]
     /\ holds' = [m \in Ids |-> CASE m = id -> account
                                  [] m # id /\ m \in holders -> None
                                  [] OTHER -> holds[m]]
     /\ had' = had \cup {<<id, account>>}
     /\ purged' = purged \ {account}
     /\ mustSignIn' = mustSignIn \cup {id}
     /\ banned' = banned \ {account}
  /\ card' = None
  /\ UNCHANGED <<mailbox, issuer, tokens, sessions, removed, seats, auto, out>>

autoEnds ==
  /\ AUTO_ENDS
  /\ auto
  /\ Plain
  /\ auto' = FALSE
  /\ UNCHANGED <<made, members, mailbox, issuer, records, tokens, sessions,
                 removed, purged, seats, card, holds, out, mustSignIn, banned,
                 had>>

setRole(id, role) ==
  /\ ROLES
  /\ IsMember(id)
  /\ MemberOf(members, id).role # role
  /\ role = "member" => \E i \in DOMAIN members :
                          members[i].role = "owner" /\ members[i].id # id
  /\ Plain
  /\ members' = [i \in DOMAIN members |->
                   IF members[i].id = id
                   THEN [members[i] EXCEPT !.role = role] ELSE members[i]]
  /\ UNCHANGED <<made, mailbox, issuer, records, tokens, sessions, removed,
                 purged, seats, card, auto, holds, out, mustSignIn, banned, had>>

addTyped(address) ==
  /\ TYPED
  /\ Room
  /\ \A i \in DOMAIN members : members[i].emailKey # address
  /\ Plain
  /\ Make("mallory", address)
  /\ UNCHANGED <<mailbox, issuer, records, tokens, sessions, removed, purged,
                 seats, card, auto, holds, out, mustSignIn, banned, had>>

\* The files of a delete: the refresh token, then the member's record. When it
\* stops between them (~ends), a second delete starts again with the token. The
\* account's record stays. The server drops the token in the synchronous block
\* that removes the record: a sign-in while the delete waits for the bridges
\* would leave a token, and a restore would then open the member.
remove(id, ends) ==
  /\ REMOVALS
  /\ id # "m0"
  /\ IsMember(id)
  /\ Plain
  /\ tokens' = [tokens EXCEPT ![id] = None]
  /\ IF ~ends
     THEN UNCHANGED <<members, removed, sessions, mustSignIn, banned>>
     ELSE LET inOffice == {holds[m] : m \in {o \in Ids \ {id} : IsMember(o)}}
          IN
          /\ members' = Without(members, id)
          /\ removed' = Append(removed, [MemberOf(members, id)
                                           EXCEPT !.emailKey = None])
          /\ sessions' = {s \in sessions : s.member # id}
          /\ mustSignIn' = mustSignIn \ {id}
          /\ banned' = banned \cup
               {pair[2] : pair \in {p \in had : p[1] = id /\ p[2] \notin inOffice}}
  /\ UNCHANGED <<made, mailbox, issuer, records, purged, seats, card, auto,
                 holds, out, had>>

restore(id) ==
  /\ InOffice(removed, id)
  /\ Len(members) < SEATS
  /\ Plain
  /\ removed' = Without(removed, id)
  /\ members' = Append(members, MemberOf(removed, id))
  /\ mustSignIn' = IF holds[id] = None THEN mustSignIn
                   ELSE mustSignIn \cup {id}
  /\ banned' = banned \ {pair[2] : pair \in {p \in had : p[1] = id}}
  /\ UNCHANGED <<made, mailbox, issuer, records, tokens, sessions, purged,
                 seats, card, auto, holds, out, had>>

purge(id) ==
  /\ InOffice(removed, id)
  /\ Plain
  /\ purged' = purged \cup AccountsOf(records[id])
  /\ records' = [records EXCEPT ![id] = None]
  /\ Hold(id, None)
  /\ out' = out \ {id}
  /\ removed' = Without(removed, id)
  /\ UNCHANGED <<made, members, mailbox, issuer, tokens, sessions, seats, card,
                 auto, mustSignIn, banned>>

Next ==
  \/ \E person \in Persons, verified \in Addresses \cup {"none"} :
       signIn(person, verified)
  \/ \E index \in 1..2, granted \in BOOLEAN : seatAnswer(index, granted)
  \/ \E person \in Persons, id \in Ids : connect(person, id)
  \/ \E id \in {"m0", "m1"} : useLink(id)
  \/ itMovesAddress
  \/ newIssuer
  \/ \E id \in Ids : checkRefuses(id)
  \/ \E id \in Ids : disconnect(id)
  \/ \E id \in Ids : revoke(id)
  \/ \E id \in Ids : exempt(id)
  \/ cardConnects
  \/ cardCreates
  \/ autoEnds
  \/ \E id \in Ids, role \in {"owner", "member"} : setRole(id, role)
  \/ \E address \in Addresses : addTyped(address)
  \/ \E id \in Ids, ends \in BOOLEAN : remove(id, ends)
  \/ \E id \in Ids : restore(id)
  \/ \E id \in Ids : purge(id)

Spec == Init /\ [][Next]_vars

(***************************************************************************)
(* The rules                                                               *)
(***************************************************************************)

\* The email rule. It speaks about the member as they were just before.
ByEmail == last # None /\ last.what = "email"
emailOnlyTheirs ==
  ByEmail /\ last.before # None =>
    /\ last.before.emailKey # None
    /\ mailbox[last.before.emailKey] = last.person
emailNeverOwner ==
  ByEmail /\ last.before # None => last.before.role # "owner"
\* An account of the present provider, or the mark, is never replaced.
HeldNow == last.held # None /\ last.held[1] = issuer
emailNeverReplaces == ByEmail => ~last.exempt /\ ~HeldNow
\* The one who left keeps their agents, tokens and schedules closed, also when
\* IT gives their address to a new person.
emailNeverRefused == ByEmail => ~last.out

\* On the card, an owner connects a member who is in the office, is no owner,
\* and has no account of the present provider, or a refused one.
cardConnectsOnly ==
  last # None /\ last.what = "card" =>
    /\ last.before # None
    /\ last.before.role = "member"
    /\ last.out \/ ~HeldNow

\* Refused by the provider: closed until a sign-in with the account or the mark.
\* A disconnect, a revoke, a new provider, a delete and a restore end nothing.
refusedStaysOut == \A id \in out : IsMember(id) => Standing(id) # "open"
\* An owner connected or restored them, and nobody showed the account yet.
holdUntilSignIn == \A id \in mustSignIn : IsMember(id) => Standing(id) # "open"
\* Whom an owner removed, only an owner lets in again.
removedStaysOut ==
  last # None /\ last.what # "card" => AccountOf(last.person) \notin banned

\* The records say what was done, and nothing else.
recordsAreRight ==
  \A id \in Ids :
    /\ (IF records[id] = None THEN None ELSE records[id].account) = holds[id]
    /\ ~(Exempt(records[id]) /\ HasAccount(records[id]))
\* Two first sign-ins of one person at once make one member.
oneHolder ==
  \A a, b \in Ids : a # b /\ holds[a] # None => holds[a] # holds[b]
\* The office makes no second Anna: the owners decide. A removed member keeps
\* their name for the 30 days.
namesakeAsks ==
  last # None /\ last.what = "make" =>
    \A i \in DOMAIN (members \o removed) :
      LET m == (members \o removed)[i] IN
      m.id # last.member => m.nameKey # NameOf(last.person)
\* An address names one member.
oneAddress ==
  \A i, j \in DOMAIN members :
    i # j /\ members[i].emailKey # None =>
      members[i].emailKey # members[j].emailKey
autoOnly == last # None /\ last.what = "make" => auto

(***************************************************************************)
(* States that must be possible (REACHED in models.ts): each run of        *)
(* check.sh must break one of these.                                       *)
(***************************************************************************)

NeverLinksByAddress == ~(ByEmail /\ last.member = "m1")
NeverLinksOfEarlierProvider == ~(ByEmail /\ last.held # None)
NeverEndsRefusal == ~(last # None /\ last.out)
NeverCardConnectsRefused == ~(last # None /\ last.what = "card" /\ last.out)
NeverTwoWait == ~(Len(seats) = 2 /\ seats[1].person = seats[2].person)
=============================================================================
