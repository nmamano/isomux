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
  MARK_TAKEN,  \* an owner takes the mark away
  TYPED,       \* an owner adds a member with a typed address
  BY_HAND,     \* an owner adds a person of the company
  PURGED       \* Anna was removed, more than 30 days ago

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
  card,        \* the owners' card: a seat, of a person who waits for them
  auto,
  \* Ghost: the last sign-in, or "Connect to Anna" on the owners' card; None
  \* after any other step.
  last,
  holds,       \* Ghost: the account of each member, by what was done
  out,         \* Ghost: refused by the provider, no sign-in or mark since
  covered,     \* Ghost: the same, but an owner gave them the mark since
  mustSignIn,  \* Ghost: must sign in at the provider before anything opens
  banned,      \* Ghost: accounts of whom an owner removed, let in by none
  had          \* Ghost: every <<member, account>> that ever was

vars == <<steps, made, members, mailbox, issuer, records, tokens, sessions,
          removed, purged, seats, card, auto, last, holds, out, covered,
          mustSignIn, banned, had>>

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
   groupsKey |-> issuer, allowedGroups |-> None, ownersGroup |-> None, autoMembers |-> auto]

\* A seat is [person, address, issuer]: the address only when the provider
\* calls it verified, else None; the issuer is the provider that answered.
SeatAccount(seat) == <<seat.issuer, seat.person>>
SeatWho(seat) ==
  WhoIs(SeatAccount(seat), seat.issuer, seat.address, NameOf(seat.person),
        members, removed, records, purged)
\* The decision of the callback, now, about an answer of the provider.
Settle(seat) ==
  SettleCallback("sign-in",
                 IF Bug("seatOfEarlierProvider") THEN issuer ELSE seat.issuer,
                 issuer, EntryOf({}, OfficeRules), SeatWho(seat), None)
StandingBy(record, token) ==
  StandingOf(record,
    IF token = None THEN None
    ELSE [token |-> "t", account |-> token, clientKey |-> issuer],
    OfficeRules, FALSE, 1)
Standing(id) == StandingBy(records[id], tokens[id])
IsMember(id) == InOffice(members, id)
Room == Len(members) < SEATS /\ made < MAX_MADE
Without(seq, id) == SelectSeq(seq, LAMBDA m : m.id # id)

Init ==
  /\ steps = 0
  /\ made = 2
  /\ members = <<[id |-> "m0", role |-> "owner", nameKey |-> "olga",
                  emailKey |-> "olga@"]>>
               \o IF PURGED THEN <<>>
                  ELSE <<[id |-> "m1", role |-> "member", nameKey |-> "anna",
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
  /\ purged = IF PURGED THEN {<<"one", "anna">>} ELSE {}
  /\ seats = <<>>
  /\ card = None
  /\ auto = AUTO
  /\ last = None
  /\ holds = tokens
  /\ out = {}
  /\ covered = {}
  /\ mustSignIn = {}
  /\ banned = purged
  /\ had = IF CONNECTED \/ PURGED THEN {<<"m1", <<"one", "anna">>>>} ELSE {}

(***************************************************************************)
(* Parts of the steps                                                      *)
(***************************************************************************)

\* Every step counts, and forgets the last sign-in unless it is one itself.
Step == steps < MAX_STEPS /\ steps' = steps + 1
Plain == Step /\ last' = None

Hold(id, account) ==
  /\ holds' = [holds EXCEPT ![id] = account]
  /\ had' = IF account = None THEN had ELSE had \cup {<<id, account>>}

\* from is a seat.
SaveSignIn(id, from) ==
  LET account == SeatAccount(from) IN
  /\ tokens' = [tokens EXCEPT ![id] = account]
  /\ records' =
       IF Bug("signInKeepsOldAccount") /\ HasAccount(records[id])
       THEN records
       ELSE [records EXCEPT ![id] = AfterSignIn(@, account, from.issuer, 1)]
  /\ Hold(id, account)
  /\ out' = out \ {id}
  /\ covered' = covered \ {id}
  /\ mustSignIn' = mustSignIn \ {id}

\* The mark goes, and what it covered counts again.
Uncover(id) ==
  /\ out' = IF id \in covered THEN out \cup {id} ELSE out
  /\ covered' = covered \ {id}

\* theirs: they had this very account at some time.
Last(what, seat, id) ==
  [what |-> what, person |-> seat.person, member |-> id,
   before |-> MemberOf(members, id), exempt |-> Exempt(records[id]),
   held |-> holds[id], out |-> id \in out,
   theirs |-> <<id, SeatAccount(seat)>> \in had]

SignInAs(id, seat, what) ==
  /\ last' = Last(IF holds[id] = SeatAccount(seat) THEN "account" ELSE what,
                  seat, id)
  /\ SaveSignIn(id, seat)
  /\ sessions' = sessions \cup {[member |-> id, person |-> seat.person]}

\* A new member: the next id, at the end of the list.
MakeAs(person, role, emailKey) ==
  /\ made' = made + 1
  /\ members' = Append(members, [id |-> NextId, role |-> role,
                                 nameKey |-> NameOf(person),
                                 emailKey |-> emailKey])
Make(person, emailKey) == MakeAs(person, "member", emailKey)

(***************************************************************************)
(* Sign-ins                                                                *)
(***************************************************************************)

\* A person signs in at the provider. They can write any address there; the
\* provider calls it verified only when it is theirs, and the office drops any
\* other ("none").
signIn(person, verified) ==
  LET seat == [person |-> person,
               address |-> IF verified = "none" THEN None ELSE verified,
               issuer |-> issuer]
      result == Settle(seat)
      make == DecideNewcomer(SeatWho(seat), OfficeRules) = "make"
  IN
  /\ verified # "none" => mailbox[verified] = person
  /\ Step
  /\ \/ /\ result.do = "sign-in"
        /\ SignInAs(result.member, seat, "email")
        /\ UNCHANGED <<seats, card>>
     \/ /\ result.do = "newcomer"
        /\ last' = None
        /\ seats' = IF make THEN Append(seats, seat) ELSE seats
        /\ card' = IF make THEN card ELSE seat
        /\ UNCHANGED <<records, tokens, sessions, holds, out, covered,
                       mustSignIn, had>>
  /\ UNCHANGED <<made, members, mailbox, issuer, removed, purged, auto, banned>>

\* The seat call answers. The office decides again in the step that makes them.
\* "stops": the office ends after it saved the member and before their account.
seatAnswer(index, answer) ==
  /\ index \in DOMAIN seats
  /\ Step
  /\ LET seat == seats[index]
         once == Bug("seatDecidedOnce")
         result == IF once THEN [do |-> "newcomer", member |-> None]
                   ELSE Settle(seat)
         make == DecideNewcomer(IF once THEN Who("new", None, None)
                                ELSE SeatWho(seat), OfficeRules) = "make"
         goes == answer # "refused" /\ Room
     IN
     /\ seats' = IF answer = "stops" THEN <<>>
                 ELSE [i \in 1..(Len(seats) - 1) |->
                         IF i < index THEN seats[i] ELSE seats[i + 1]]
     /\ CASE ~goes \/ result.do \notin {"sign-in", "newcomer"} ->
               /\ last' = None
               /\ UNCHANGED <<made, members, records, tokens, sessions, card,
                              holds, out, covered, mustSignIn, had>>
          [] goes /\ result.do = "sign-in" ->
               /\ SignInAs(result.member, seat, "email")
               /\ UNCHANGED <<made, members, card>>
          [] goes /\ result.do = "newcomer" /\ ~make ->
               /\ last' = None
               /\ card' = seat
               /\ UNCHANGED <<made, members, records, tokens, sessions, holds,
                              out, covered, mustSignIn, had>>
          [] goes /\ result.do = "newcomer" /\ make /\ answer = "stops" ->
               /\ last' = None
               /\ Make(seat.person, None)
               /\ UNCHANGED <<records, tokens, sessions, card, holds, out,
                              covered, mustSignIn, had>>
          [] OTHER ->
               /\ SignInAs(NextId, seat, "make")
               /\ Make(seat.person, seat.address)
               /\ UNCHANGED card
  /\ UNCHANGED <<mailbox, issuer, removed, purged, auto, banned>>

\* A member who is signed in connects the account of the person at the browser.
connect(person, id) ==
  LET seat == [person |-> person, address |-> None, issuer |-> issuer] IN
  /\ [member |-> id, person |-> person] \in sessions
  /\ DecideConnect(AccountOf(person), issuer, EntryOf({}, OfficeRules), issuer,
                   issuer, SeatWho(seat),
                   IF Standing(id) = "open" THEN id ELSE None, records[id])
       = "ok"
  /\ Plain
  /\ SaveSignIn(id, seat)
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
                 purged, seats, card, auto, holds, out, covered, mustSignIn,
                 banned, had>>

(***************************************************************************)
(* At the provider                                                         *)
(***************************************************************************)

itMovesAddress ==
  /\ mailbox["anna@"] # "nora"
  /\ Plain
  /\ mailbox' = [mailbox EXCEPT !["anna@"] = "nora"]
  /\ UNCHANGED <<made, members, issuer, records, tokens, sessions, removed,
                 purged, seats, card, auto, holds, out, covered, mustSignIn,
                 banned, had>>

newIssuer ==
  /\ NEW_ISSUER
  /\ issuer = "one"
  /\ Plain
  /\ issuer' = "two"
  /\ UNCHANGED <<made, members, mailbox, records, tokens, sessions, removed,
                 purged, seats, card, auto, holds, out, covered, mustSignIn,
                 banned, had>>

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
                 seats, card, auto, holds, covered, mustSignIn, banned, had>>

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
                 seats, card, auto, out, covered, banned>>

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
                 out, covered, banned>>

exempt(id) ==
  /\ IsMember(id)
  /\ ~Exempt(records[id])
  /\ Plain
  /\ records' = [records EXCEPT ![id] = AfterExempt(@, 1)]
  /\ tokens' = [tokens EXCEPT ![id] = None]
  /\ Hold(id, None)
  /\ covered' = IF id \in out THEN covered \cup {id} ELSE covered
  /\ out' = out \ {id}
  /\ mustSignIn' = mustSignIn \ {id}
  /\ UNCHANGED <<made, members, mailbox, issuer, sessions, removed, purged,
                 seats, card, auto, banned>>

markTaken(id) ==
  /\ MARK_TAKEN
  /\ IsMember(id)
  /\ Exempt(records[id])
  /\ Plain
  /\ Uncover(id)
  /\ LET record == AfterMarkTaken(records[id]) IN
     /\ records' = [records EXCEPT ![id] = record]
     /\ sessions' = IF StandingBy(record, tokens[id]) = "refused"
                    THEN {s \in sessions : s.member # id} ELSE sessions
  /\ UNCHANGED <<made, members, mailbox, issuer, tokens, removed, purged,
                 seats, card, auto, holds, mustSignIn, banned, had>>

\* The card: connect the account to the member it names, bring a removed member
\* back, or make a new member. Each click asks again who the person is.
Waits == card # None /\ card.issuer = issuer

cardConnects ==
  /\ Waits
  /\ OwnerMayConnect(SeatWho(card), issuer, members, records)
  /\ LET id == AlikeOf(SeatWho(card))
         account == AccountOf(card.person)
     IN
     /\ Step
     /\ last' = Last("card", card, id)
     /\ records' = [records EXCEPT ![id] = AfterOwnerConnects(@, account, issuer)]
     /\ Uncover(id)
     /\ tokens' = [tokens EXCEPT ![id] = None]
     /\ Hold(id, account)
     /\ mustSignIn' = mustSignIn \cup {id}
     /\ banned' = banned \ {account}
     /\ purged' = IF Bug("cardKeepsPurged") THEN purged ELSE purged \ {account}
  /\ card' = None
  /\ UNCHANGED <<made, members, mailbox, issuer, sessions, removed, seats, auto>>

\* What a restore does beside the account. After Hold, or UNCHANGED of its
\* variables: it reads the new values.
BringBack(id) ==
  /\ members' = Append(members, MemberOf(removed, id))
  /\ removed' = Without(removed, id)
  /\ mustSignIn' = IF holds'[id] = None THEN mustSignIn
                   ELSE mustSignIn \cup {id}
  /\ banned' = banned \ {pair[2] : pair \in {p \in had' : p[1] = id}}

cardRestores ==
  /\ Waits
  /\ OwnerMayRestore(SeatWho(card), removed)
  /\ Len(members) < SEATS
  /\ LET id == SeatWho(card).id
         account == AccountOf(card.person)
     IN
     /\ Step
     /\ last' = Last("restore", card, id)
     /\ IF records[id].account = account \/ Bug("restoreForgetsAccount")
        THEN UNCHANGED <<records, out, covered>>
        ELSE /\ records' =
                  [records EXCEPT ![id] = AfterOwnerConnects(@, account, issuer)]
             /\ Uncover(id)
     /\ Hold(id, account)
     /\ BringBack(id)
  /\ card' = None
  /\ UNCHANGED <<made, mailbox, issuer, tokens, sessions, purged, seats, auto>>

cardCreates ==
  /\ Waits
  /\ SeatWho(card).kind # "member"
  /\ Room
  /\ LET account == AccountOf(card.person)
         holders == {id \in Ids : HasAccount(records[id])
                                    /\ records[id].account = account}
         id == NextId
     IN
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
  /\ UNCHANGED <<mailbox, issuer, tokens, sessions, removed, seats, auto, out,
                 covered>>

autoEnds ==
  /\ AUTO_ENDS
  /\ auto
  /\ Plain
  /\ auto' = FALSE
  /\ UNCHANGED <<made, members, mailbox, issuer, records, tokens, sessions,
                 removed, purged, seats, card, holds, out, covered, mustSignIn,
                 banned, had>>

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
                 purged, seats, card, auto, holds, out, covered, mustSignIn,
                 banned, had>>

addTyped(address) ==
  /\ TYPED
  /\ Room
  /\ \A i \in DOMAIN members : members[i].emailKey # address
  /\ Plain
  /\ Make("mallory", address)
  /\ UNCHANGED <<mailbox, issuer, records, tokens, sessions, removed, purged,
                 seats, card, auto, holds, out, covered, mustSignIn, banned,
                 had>>

\* They used the link. Also a person whom an owner removed: once the name is
\* free, that is how an owner brings them back.
addByHand(person, role) ==
  /\ BY_HAND
  /\ Room
  /\ \A i \in DOMAIN (members \o removed) :
       (members \o removed)[i].nameKey # NameOf(person)
  /\ Plain
  /\ MakeAs(person, role, None)
  /\ sessions' = sessions \cup {[member |-> NextId, person |-> person]}
  /\ UNCHANGED <<mailbox, issuer, records, tokens, removed, purged, seats, card,
                 auto, holds, out, covered, mustSignIn, banned, had>>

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
                 holds, out, covered, had>>

restore(id) ==
  /\ InOffice(removed, id)
  /\ Len(members) < SEATS
  /\ Plain
  /\ UNCHANGED <<made, mailbox, issuer, records, tokens, sessions, purged,
                 seats, card, auto, holds, out, covered, had>>
  /\ BringBack(id)

purge(id) ==
  /\ InOffice(removed, id)
  /\ Plain
  /\ LET others == {o \in Ids \ {id} : records[o] # None} IN
     purged' = purged \cup
                 PurgedAccounts(records[id], {records[o] : o \in others})
  /\ records' = [records EXCEPT ![id] = None]
  /\ Hold(id, None)
  /\ out' = out \ {id}
  /\ covered' = covered \ {id}
  /\ removed' = Without(removed, id)
  /\ UNCHANGED <<made, members, mailbox, issuer, tokens, sessions, seats, card,
                 auto, mustSignIn, banned>>

Next ==
  \/ \E person \in Persons, verified \in Addresses \cup {"none"} :
       signIn(person, verified)
  \/ \E index \in 1..2, answer \in {"granted", "refused", "stops"} :
       seatAnswer(index, answer)
  \/ \E person \in Persons, id \in Ids : connect(person, id)
  \/ \E id \in {"m0", "m1"} : useLink(id)
  \/ itMovesAddress
  \/ newIssuer
  \/ \E id \in Ids : checkRefuses(id)
  \/ \E id \in Ids : disconnect(id)
  \/ \E id \in Ids : revoke(id)
  \/ \E id \in Ids : exempt(id)
  \/ \E id \in Ids : markTaken(id)
  \/ cardConnects
  \/ cardRestores
  \/ cardCreates
  \/ autoEnds
  \/ \E id \in Ids, role \in {"owner", "member"} : setRole(id, role)
  \/ \E address \in Addresses : addTyped(address)
  \/ \E person \in Persons, role \in {"owner", "member"} : addByHand(person, role)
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

\* The card brings back only a removed member who had this very account.
cardRestoresOnly == last # None /\ last.what = "restore" => last.theirs

\* Refused by the provider: closed until a sign-in with the account or the mark.
\* A disconnect, a revoke, a new provider, a delete and a restore end nothing.
refusedStaysOut == \A id \in out : IsMember(id) => Standing(id) # "open"
\* An owner connected or restored them, and nobody showed the account yet.
holdUntilSignIn == \A id \in mustSignIn : IsMember(id) => Standing(id) # "open"
\* Whom an owner removed, only an owner lets in again.
removedStaysOut ==
  last # None /\ last.what \notin {"card", "restore"} =>
    AccountOf(last.person) \notin banned

\* The records say what was done, and nothing else.
recordsAreRight ==
  \A id \in Ids :
    /\ (IF records[id] = None THEN None ELSE records[id].account) = holds[id]
    /\ ~(Exempt(records[id]) /\ HasAccount(records[id]))
\* Two first sign-ins of one person at once make one member.
oneHolder ==
  \A a, b \in Ids : a # b /\ holds[a] # None => holds[a] # holds[b]
\* An account that is only known as removed is nobody's: the member's own Connect
\* does not take it, and an owner who gives it to a member takes it off the list.
purgedIsNobodys == \A id \in Ids : holds[id] \notin purged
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
\* An answer of a provider that the office no longer uses opens nothing.
presentProvider ==
  last # None => holds[last.member] = AccountOf(last.person)
autoOnly == last # None /\ last.what = "make" => auto

(***************************************************************************)
(* States that must be possible (REACHED in models.ts): each run of        *)
(* check.sh must break one of these.                                       *)
(***************************************************************************)

NeverLinksByAddress == ~(ByEmail /\ last.member = "m1")
NeverLinksOfEarlierProvider == ~(ByEmail /\ last.held # None)
NeverEndsRefusal == ~(last # None /\ last.out)
NeverCardConnectsRefused == ~(last # None /\ last.what = "card" /\ last.out)
NeverCardRestores ==
  ~(last # None /\ last.what = "restore" /\ last.held # None)
NeverCardRestoresLost ==
  ~(last # None /\ last.what = "restore" /\ last.held = None)
NeverConnectsAfterStop ==
  ~(last # None /\ last.what = "card" /\ last.member = "m2")
NeverConnectsPurged ==
  ~(/\ last # None
    /\ last.what = "card"
    /\ \E pair \in had : /\ pair[2] = AccountOf(last.person)
                         /\ pair[1] # last.member
                         /\ ~InOffice(members \o removed, pair[1]))
NeverOwnerOnCard ==
  ~(/\ card # None
    /\ AccountOf(card.person) \in purged
    /\ AlikeOf(SeatWho(card)) # None
    /\ IsMember(AlikeOf(SeatWho(card)))
    /\ MemberOf(members, AlikeOf(SeatWho(card))).role = "owner")
NeverTwoWait == ~(Len(seats) = 2 /\ seats[1].person = seats[2].person)
=============================================================================
