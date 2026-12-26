------------------------------- MODULE Groups ------------------------------
(***************************************************************************)
(* Company sign-in, groups and roles: groups.tla.ts in TLA+, with the same *)
(* steps and rules under the same names. Two members, Olga (an owner) and  *)
(* Anna. The writes are one step here; Check.tla takes them apart. The     *)
(* decisions are in Rules.tla. "Ghost" marks what the steps write down     *)
(* only for the rules.                                                     *)
(***************************************************************************)
EXTENDS Rules

CONSTANTS
  OLGA_CONNECTED,
  ANNA_OWNER,
  SETTINGS,  \* changes of the group settings
  BY_HAND,   \* role changes and marks by an owner
  TOO_MANY   \* the provider sends its marker

VARIABLES
  roles,
  records,
  inGroups,  \* at the provider: the groups of each person
  tooMany,   \* the provider sends its marker for this person
  rules,
  count,
  told,      \* "the last owner is not in the owners group"
  refused,   \* Ghost: refused by the provider or its groups, and no sign-in or
             \* mark since
  last       \* Ghost: the last role that a claim decided: [id, before,
             \* inOwners, another]; None after any other step

vars == <<roles, records, inGroups, tooMany, rules, count, told, refused, last>>

Ids == {"olga", "anna"}
Other(id) == IF id = "olga" THEN "anna" ELSE "olga"
Fresh == AfterSignIn(None, "acc", "idp", 0)
Token == [token |-> "t", account |-> "acc", clientKey |-> "c"]

Standing(id) == StandingOf(records[id], Token, rules, FALSE, 0)
OpenOwner(id) == roles[id] = "owner" /\ Standing(id) = "open"
Claims(id) == IF tooMany[id] THEN TooMany ELSE inGroups[id]
\* What the provider's groups say of a person, by the settings of now.
Allowed(id) ==
  CASE tooMany[id] -> IF rules.allowedGroups # None \/ rules.ownersGroup # None
                      THEN "cannot tell" ELSE "yes"
    [] OTHER -> IF rules.allowedGroups = None \/ "users" \in inGroups[id]
                THEN "yes" ELSE "no"

Init ==
  /\ roles = [id \in Ids |-> IF id = "olga" \/ ANNA_OWNER THEN "owner"
                             ELSE "member"]
  /\ records = [id \in Ids |-> IF id = "olga" /\ ~OLGA_CONNECTED THEN None
                               ELSE Fresh]
  /\ inGroups = [id \in Ids |-> IF id = "olga" \/ ANNA_OWNER
                                THEN {"users", "owners"} ELSE {"users"}]
  /\ tooMany = [id \in Ids |-> FALSE]
  /\ rules = [on |-> TRUE, onlyCompany |-> FALSE, issuer |-> "idp",
              clientKey |-> "c", allowedGroups |-> {"users"},
              ownersGroup |-> None, autoMembers |-> TRUE]
  /\ count = [settings |-> 0, byHand |-> 0]
  /\ told = FALSE
  /\ refused = [id \in Ids |-> FALSE]
  /\ last = None

\* The other member's standing does not change in the same step.
ApplyRole(id, inOwnersGroup) ==
  LET other == Other(id)
      after == RoleAfter(roles[id], inOwnersGroup, rules,
                 IF Bug("pausedOwnerCounts") THEN roles[other] = "owner"
                 ELSE OpenOwner(other))
  IN
  /\ last' = [id |-> id, before |-> roles[id],
              inOwners |-> "owners" \in inGroups[id],
              another |-> roles[other] = "owner" /\ ~refused[other]]
  /\ roles' = [roles EXCEPT ![id] = after.role]
  /\ told' = after.tellOwners
NoRole == last' = None /\ UNCHANGED <<roles, told>>

itChangesGroup(id, group) ==
  /\ inGroups' = [inGroups EXCEPT ![id] =
                    IF group \in @ THEN @ \ {group} ELSE @ \cup {group}]
  /\ NoRole
  /\ UNCHANGED <<records, tooMany, rules, count, refused>>

itAddsMany(id) ==
  /\ TOO_MANY
  /\ tooMany' = [tooMany EXCEPT ![id] = ~@]
  /\ NoRole
  /\ UNCHANGED <<records, inGroups, rules, count, refused>>

checked(id) ==
  LET result == SettleCheck([kind |-> "groups", groups |-> Claims(id)],
                            Token, Token, records[id], rules)
  IN
  /\ refused' = IF HasAccount(records[id]) /\ Allowed(id) = "no"
                THEN [refused EXCEPT ![id] = TRUE] ELSE refused
  /\ CASE result.do = "refuse" ->
            /\ records' = [records EXCEPT ![id] = AfterRefusal(@)]
            /\ NoRole
       [] result.do = "good" ->
            /\ records' = [records EXCEPT ![id] = AfterGood(@, 0)]
            /\ ApplyRole(id, result.inOwnersGroup)
       [] OTHER -> NoRole /\ UNCHANGED records
  /\ UNCHANGED <<inGroups, tooMany, rules, count>>

signIn(id) ==
  LET entry == EntryOf(Claims(id), rules) IN
  /\ HasAccount(records[id])
  /\ refused' = IF Allowed(id) = "cannot tell" THEN refused
                ELSE [refused EXCEPT ![id] = Allowed(id) = "no"]
  /\ CASE entry.ok ->
            /\ records' = [records EXCEPT ![id] = Fresh]
            /\ ApplyRole(id, entry.inOwnersGroup)
       [] ~entry.ok /\ entry.reason = "not_in_group" ->
            /\ records' = [records EXCEPT ![id] = AfterRefusal(@)]
            /\ NoRole
       [] OTHER -> NoRole /\ UNCHANGED records
  /\ UNCHANGED <<inGroups, tooMany, rules, count>>

setAllowed(everyone) ==
  /\ count.settings < SETTINGS
  /\ (rules.allowedGroups = None) # everyone
  /\ count' = [count EXCEPT !.settings = @ + 1]
  /\ rules' = [rules EXCEPT !.allowedGroups =
                 IF everyone THEN None ELSE {"users"}]
  /\ NoRole
  /\ UNCHANGED <<records, inGroups, tooMany, refused>>

setOwnersGroup(set) ==
  /\ count.settings < SETTINGS
  /\ (rules.ownersGroup # None) # set
  /\ count' = [count EXCEPT !.settings = @ + 1]
  /\ rules' = [rules EXCEPT !.ownersGroup = IF set THEN "owners" ELSE None]
  /\ NoRole
  /\ UNCHANGED <<records, inGroups, tooMany, refused>>

\* By hand, by an owner who is in. While an owners group is set, the role of a
\* member with a company account cannot be changed by hand.
ByHand ==
  /\ count.byHand < BY_HAND
  /\ \E owner \in Ids : OpenOwner(owner)
  /\ count' = [count EXCEPT !.byHand = @ + 1]

setRole(id, role) ==
  /\ ByHand
  /\ roles[id] # role
  /\ ~(rules.ownersGroup # None /\ HasAccount(records[id]))
  /\ role = "member" => OpenOwner(Other(id))
  /\ roles' = [roles EXCEPT ![id] = role]
  /\ last' = None
  /\ UNCHANGED <<records, inGroups, tooMany, rules, told, refused>>

exempt(id) ==
  /\ ByHand
  /\ ~Exempt(records[id])
  /\ refused' = [refused EXCEPT ![id] = FALSE]
  /\ records' = [records EXCEPT ![id] = AfterExempt(@, 0)]
  /\ NoRole
  /\ UNCHANGED <<inGroups, tooMany, rules>>

Next ==
  \/ \E id \in Ids, group \in {"users", "owners"} : itChangesGroup(id, group)
  \/ \E id \in Ids : itAddsMany(id)
  \/ \E id \in Ids : checked(id)
  \/ \E id \in Ids : signIn(id)
  \/ \E everyone \in BOOLEAN : setAllowed(everyone)
  \/ \E set \in BOOLEAN : setOwnersGroup(set)
  \/ \E id \in Ids, role \in {"owner", "member"} : setRole(id, role)
  \/ \E id \in Ids : exempt(id)

Spec == Init /\ [][Next]_vars

(***************************************************************************)
(* The rules                                                               *)
(***************************************************************************)

\* In when the provider's groups allow it, and only then. "Too many groups"
\* changes nothing, and the owners group alone does not let a person in.
groupsDecide == \A id \in Ids : (Standing(id) = "open") = ~refused[id]
\* With an owners group, it alone decides who is an owner; but the last owner
\* who may come in stays one, and the owners hear of it.
ownersGroupDecides ==
  last # None /\ rules.ownersGroup # None =>
    (roles[last.id] = "owner")
      = (last.inOwners \/ (last.before = "owner" /\ ~last.another))
keptOwnerIsTold ==
  last # None =>
    told = /\ rules.ownersGroup # None
           /\ ~last.inOwners
           /\ last.before = "owner"
           /\ ~last.another
\* Without an owners group, no claim changes a role.
noClaimWithoutGroup ==
  last # None /\ rules.ownersGroup = None => roles[last.id] = last.before

(***************************************************************************)
(* States that must be possible (REACHED in models.ts)                    *)
(***************************************************************************)

NeverTakesOwnerRole ==
  ~(last # None /\ last.before = "owner" /\ roles[last.id] = "member")
NeverKeepsLastOwner == ~told
=============================================================================
