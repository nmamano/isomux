------------------------------- MODULE Rules -------------------------------
(***************************************************************************)
(* A copy of the decisions in server/company-sign-in/rules.ts: one         *)
(* operator for each function, with the same name and the same order of    *)
(* the checks. The four models of this folder use it. None stands for     *)
(* null and undefined, sets for the lists whose order means nothing.       *)
(*                                                                         *)
(* Bugs holds the planted bugs of a run ({} in every model). Each name is  *)
(* one of formal/company-sign-in/bugs.ts and does what the edit there does.*)
(***************************************************************************)
EXTENDS Integers, FiniteSets, Sequences

CONSTANTS None, Bugs

Bug(name) == name \in Bugs

\* BEGIN CONFORMANCE
HOLD_AFTER_HOURS == 24
LINKS_AND_CODES == {"sign-in-link", "device-link", "confirm-link", "email-code"}
\* END CONFORMANCE

\* The first element of a sequence with P, else None (Array.find).
Find(seq, P(_)) ==
  IF \E i \in DOMAIN seq : P(seq[i])
  THEN seq[CHOOSE i \in DOMAIN seq :
             P(seq[i]) /\ \A j \in 1..(i - 1) : ~P(seq[j])]
  ELSE None

\* AccountRecord: [account, issuer, formerAccounts, refused, lastGoodAt, exempt].
\* StoredToken: [token, account, clientKey].
\* CompanyRules: [on, onlyCompany, issuer, clientKey, groupsKey, allowedGroups,
\* ownersGroup, autoMembers]. A time is a number of hours.
Refused(record) == record # None /\ record.refused
Exempt(record) == record # None /\ record.exempt
HasAccount(record) == record # None /\ record.account # None

(***************************************************************************)
(* Pause                                                                   *)
(***************************************************************************)

StandingOf(record, stored, rules, unreadable, now) ==
  CASE unreadable /\ ~Bug("readsDamageAsEmpty") -> "hold"
    [] OTHER ->
  CASE Exempt(record) /\ ~Bug("markDoesNotCover") -> "open"
    [] OTHER ->
  CASE /\ Refused(record)
       /\ ~Bug("refusedIgnored")
       /\ Bug("offEndsRefusal") => rules.on -> "refused"
    [] OTHER ->
  CASE \/ ~rules.on /\ ~Bug("offKeepsHold")
       \/ ~HasAccount(record) -> "open"
    [] OTHER ->
  CASE /\ stored = None \/ stored.account # record.account
       /\ ~Bug("opensWithoutToken")
       /\ ~Bug("backupOpens") -> "hold"
    [] OTHER ->
  IF now - record.lastGoodAt >= HOLD_AFTER_HOURS /\ ~Bug("neverHolds")
  THEN "hold" ELSE "open"

MayUse(way, standing, record, rules, fromAdminSocket) ==
  CASE fromAdminSocket /\ way = "sign-in-link" /\ ~Bug("adminLinkShut") -> TRUE
    [] OTHER ->
  CASE standing # "open" ->
         fromAdminSocket /\ (standing = "hold" \/ Bug("adminOpensRefused"))
    [] OTHER ->
  CASE ~rules.on \/ way \notin LINKS_AND_CODES \/ fromAdminSocket -> TRUE
    [] OTHER ->
  CASE HasAccount(record) /\ ~Bug("linksBesideAccount") -> FALSE
    [] OTHER ->
  \/ ~rules.onlyCompany
  \/ Bug("secondSwitchIgnored")
  \/ Exempt(record) /\ ~Bug("guestsShutOut")

OnlyCompanyShutsOut(standing, record) ==
  /\ standing = "open"
  /\ ~HasAccount(record)
  /\ ~Exempt(record) \/ Bug("secondSwitchAsksGuests")
  /\ ~Bug("secondSwitchWaitsForNobody")

(***************************************************************************)
(* The callback                                                            *)
(*                                                                         *)
(* A purpose is [kind, session], the session None for a sign-in. A pending *)
(* flow is [state, providerHash, purpose, expiresAt].                      *)
(***************************************************************************)

\* "ok" or the reason of the refusal.
AdmitCallback(pending, state, session, providerHash, now) ==
  CASE pending = None -> "no_pending"
    [] OTHER ->
  CASE now >= pending.expiresAt /\ ~Bug("neverExpires") -> "expired"
    [] OTHER ->
  CASE state # pending.state /\ ~Bug("stateIgnored") -> "state"
    [] OTHER ->
  CASE providerHash # pending.providerHash /\ ~Bug("asksOldProvider") ->
         "provider_changed"
    [] OTHER ->
  CASE /\ pending.purpose.kind # "sign-in"
       /\ pending.purpose.session # session
       /\ ~Bug("otherSession") -> "session"
    [] OTHER -> "ok"

\* An Entry: [ok, inOwnersGroup, reason].
\* A Who: [kind, id, by, alike], None where the code has no such field.
\* The result: [do, member].
SettleCallback(kind, usedProviderHash, providerHash, entry, who, sessionMember) ==
  LET Do(do, member) == [do |-> do, member |-> member]
      holder == who.kind = "member" /\ who.by = "account"
  IN
  CASE providerHash # usedProviderHash /\ ~Bug("answerOfOldProvider") ->
         Do("provider_changed", None)
    [] OTHER ->
  CASE kind # "sign-in" ->
         IF sessionMember # None THEN Do("show", sessionMember)
                                 ELSE Do("session_ended", None)
    [] OTHER ->
  CASE ~entry.ok /\ ~Bug("signInIgnoresGroups") ->
         IF /\ holder
            /\ entry.reason = "not_in_group"
            /\ ~Bug("signInRefusesNobody")
         THEN Do("refuse", who.id) ELSE Do("not_allowed", None)
    [] OTHER ->
  CASE who.kind # "member" ->
         IF sessionMember # None /\ ~Bug("newcomerTakesSession")
         THEN Do("conflict", None) ELSE Do("newcomer", None)
    [] OTHER ->
  IF sessionMember # None /\ sessionMember # who.id /\ ~Bug("noConflict")
  THEN Do("conflict", None) ELSE Do("sign-in", who.id)

\* "ok" or the reason of the refusal.
DecideConnect(account, issuer, entry, usedProviderHash, providerHash, who,
              sessionMember, record) ==
  CASE sessionMember = None -> "session_ended"
    [] OTHER ->
  CASE providerHash # usedProviderHash /\ ~Bug("connectsOldProvider") ->
         "provider_changed"
    [] OTHER ->
  CASE ~entry.ok -> "not_allowed"
    [] OTHER ->
  CASE who.kind = "removed" /\ ~Bug("connectOpensPurged") -> "account_removed"
    [] OTHER ->
  CASE /\ who.kind = "member"
       /\ who.by = "account"
       /\ who.id # sessionMember
       /\ ~Bug("takesAnAccount") -> "account_taken"
    [] OTHER ->
  CASE /\ HasAccount(record)
       /\ record.account # account
       /\ record.issuer = issuer
       /\ ~Bug("replacesInSilence") -> "member_has_account"
    [] OTHER -> "ok"

(***************************************************************************)
(* Who the person is                                                       *)
(*                                                                         *)
(* A member is [id, role, nameKey, emailKey]. members and removed are      *)
(* sequences: the first of two with one name counts. records is a function *)
(* of the member ids, None where there is no record.                       *)
(***************************************************************************)

Who(kind, id, by) == [kind |-> kind, id |-> id, by |-> by, alike |-> None]
MemberOf(members, id) == Find(members, LAMBDA m : m.id = id)
InOffice(members, id) == \E i \in DOMAIN members : members[i].id = id

WhoIs(account, issuer, verifiedEmailKey, nameKey, members, removed, records,
      removedAccounts) ==
  LET holders == {id \in DOMAIN records :
                    IF Bug("anyAccountOpens") THEN HasAccount(records[id])
                    ELSE HasAccount(records[id]) /\ records[id].account = account}
      holder == CHOOSE id \in holders : TRUE
      former == {id \in DOMAIN records :
                   /\ records[id] # None
                   /\ ~InOffice(members, id)
                   /\ account \in records[id].formerAccounts}
      byEmail == IF verifiedEmailKey = None /\ ~Bug("unverifiedAddress")
                 THEN None
                 ELSE Find(members, LAMBDA m : m.emailKey = verifiedEmailKey)
      byName == Find(members, LAMBDA m : m.nameKey = nameKey)
      alike == IF byEmail # None THEN byEmail ELSE byName
      record == records[byEmail.id]
      connected == HasAccount(record) /\ record.issuer = issuer
      mayLink == /\ byEmail.role # "owner" \/ Bug("emailMakesOwner")
                 /\ ~connected \/ Bug("emailReplacesAccount")
                 /\ ~Exempt(record) \/ Bug("emailReplacesMark")
                 /\ ~Refused(record) \/ Bug("emailOfRefused")
      sameName == IF byName # None \/ Bug("forgetsRemovedName") THEN byName
                  ELSE Find(removed, LAMBDA m : m.nameKey = nameKey)
  IN
  CASE holders # {} ->
         IF InOffice(members, holder) THEN Who("member", holder, "account")
         ELSE IF Bug("forgetsRemoved") THEN Who("new", None, None)
         ELSE Who("removed", holder, None)
    [] OTHER ->
  CASE former # {} /\ ~Bug("forgetsDisconnected") ->
         Who("removed", CHOOSE id \in former : TRUE, None)
    [] OTHER ->
  CASE account \in removedAccounts /\ ~Bug("forgetsPurged") ->
         [Who("removed", None, None) EXCEPT
            !.alike = IF alike = None THEN None ELSE alike.id]
    [] OTHER ->
  CASE byEmail # None /\ mayLink -> Who("member", byEmail.id, "email")
    [] OTHER ->
  CASE byEmail # None /\ ~Bug("addressTwice") ->
         Who("same-email", byEmail.id, None)
    [] OTHER ->
  CASE sameName # None /\ ~Bug("secondAnna") ->
         Who("same-name", sameName.id, None)
    [] OTHER -> Who("new", None, None)

DecideNewcomer(who, rules) ==
  IF /\ who.kind = "new"
     /\ rules.on
     /\ rules.autoMembers \/ Bug("alwaysMakes")
  THEN "make" ELSE "ask-owners"

AlikeOf(who) ==
  CASE who.kind \in {"same-name", "same-email"} -> who.id
    [] OTHER -> IF who.kind = "removed" /\ who.id = None THEN who.alike ELSE None

\* IF, not \/: TLC evaluates both sides of a \/ that is part of a step, and
\* None has no fields.
OwnerMayConnect(who, issuer, members, records) ==
  /\ AlikeOf(who) # None
  /\ LET member == MemberOf(members, AlikeOf(who))
         record == records[AlikeOf(who)]
     IN
     /\ CASE Bug("cardConnectsOwner") \/ Bug("cardConnectsAlikeOwner") ->
               member # None
          [] Bug("cardConnectsRemoved") ->
               IF member = None THEN TRUE ELSE member.role # "owner"
          [] OTHER -> member # None /\ member.role = "member"
     /\ IF ~HasAccount(record) THEN TRUE
        ELSE IF Bug("cardReplacesAccount") THEN record.issuer # None
        ELSE record.refused \/ record.issuer # issuer

OwnerMayRestore(who, removed) ==
  /\ IF Bug("cardRestoresNamesake") THEN who.kind # "new"
     ELSE who.kind = "removed"
  /\ InOffice(removed, who.id)

(***************************************************************************)
(* Groups and roles                                                        *)
(***************************************************************************)

\* The marker "too many groups", in place of the set of the groups.
TooMany == {"too-many"}

EntryOf(groups, rules) ==
  LET Ok(inOwners) == [ok |-> TRUE, inOwnersGroup |-> inOwners, reason |-> None]
      No(reason) == [ok |-> FALSE, inOwnersGroup |-> FALSE, reason |-> reason]
  IN
  CASE groups = TooMany ->
         IF IF Bug("tooManyAlwaysCounts") THEN rules.on
            ELSE rules.allowedGroups # None \/ rules.ownersGroup # None
         THEN No(IF Bug("tooManyIsNone") THEN "not_in_group" ELSE "too_many_groups")
         ELSE Ok(FALSE)
    [] OTHER ->
  CASE /\ rules.allowedGroups # None
       /\ IF Bug("ownersGroupLetsIn") THEN groups = {}
          ELSE rules.allowedGroups \cap groups = {} -> No("not_in_group")
    [] OTHER -> Ok(rules.ownersGroup # None /\ rules.ownersGroup \in groups)

OwnerCanComeIn(standing, signedIn, record, rules) ==
  CASE standing # "open" -> FALSE
    [] OTHER ->
  CASE signedIn \/ Exempt(record) -> TRUE
    [] OTHER ->
  CASE Bug("shutOutOwnerCounts") -> TRUE
    [] Bug("signedOutOwnerIsGone") -> FALSE
    [] OTHER -> HasAccount(record) /\ record.issuer = rules.issuer

GroupDecidesRole(record, rules) ==
  /\ rules.on
  /\ rules.ownersGroup # None
  /\ HasAccount(record)
  /\ record.issuer = rules.issuer
  /\ ~record.refused

\* otherOpenOwner: another owner who can come in (OwnerCanComeIn).
RoleAfter(role, inOwnersGroup, rules, otherOpenOwner) ==
  LET Is(r, tell) == [role |-> r, tellOwners |-> tell] IN
  CASE rules.ownersGroup = None /\ ~Bug("claimChangesRole") -> Is(role, FALSE)
    [] OTHER ->
  CASE inOwnersGroup -> Is("owner", FALSE)
    [] OTHER ->
  IF role = "owner" /\ ~otherOpenOwner /\ ~Bug("lastOwnerDemoted")
  THEN Is("owner", ~Bug("nobodyIsTold")) ELSE Is("member", FALSE)

(***************************************************************************)
(* The check                                                               *)
(*                                                                         *)
(* An answer is [kind, groups, groupsKey], the key None when the groups    *)
(* were not read. The result: [do, dropToken, inOwnersGroup].              *)
(***************************************************************************)

KeepsNewToken(sent, stored) ==
  /\ stored # None
  /\ (stored.token = sent.token) # Bug("newTokenLost")
  /\ stored.account = sent.account
  /\ stored.clientKey = sent.clientKey

SettleCheck(answer, sent, stored, record, rules) ==
  LET Do(do, inOwners) ==
        [do |-> do, dropToken |-> FALSE, inOwnersGroup |-> inOwners]
      Nothing == Do("nothing", FALSE)
      CannotTell == Do("cannot-tell", FALSE)
      Refuse(dropToken) ==
        [do |-> "refuse", dropToken |-> dropToken, inOwnersGroup |-> FALSE]
      needed == rules.allowedGroups # None \/ rules.ownersGroup # None
      unread == IF Bug("asksOnlyWhetherRead") THEN answer.groupsKey = None
                ELSE answer.groupsKey # rules.groupsKey
      entry == EntryOf(answer.groups, rules)
  IN
  CASE \/ ~rules.on /\ ~Bug("checksWhenOff")
       \/ ~HasAccount(record)
       \/ stored = None -> Nothing
    [] OTHER ->
  CASE stored.account # record.account -> Nothing
    [] OTHER ->
  CASE \/ stored.token # sent.token /\ ~Bug("lateRefusal")
       \/ stored.clientKey # sent.clientKey -> Nothing
    [] OTHER ->
  CASE sent.clientKey # rules.clientKey /\ ~Bug("refusalOfOldClient") -> Nothing
    [] OTHER ->
  CASE record.refused -> Nothing
    [] OTHER ->
  CASE answer.kind = "refused" ->
         IF Bug("refusalIgnored") THEN CannotTell
         ELSE Refuse(~Bug("refusedTokenStays"))
    [] answer.kind = "unknown" ->
         IF Bug("noAnswerRefuses") THEN Refuse(FALSE) ELSE CannotTell
    [] OTHER ->
  CASE needed /\ unread /\ ~Bug("judgesUnreadGroups") -> Do("ask-again", FALSE)
    [] OTHER ->
  CASE entry.ok -> Do("good", entry.inOwnersGroup)
    [] OTHER ->
  IF entry.reason = "too_many_groups" \/ Bug("groupsNeverRefuse")
  THEN CannotTell ELSE Refuse(FALSE)

MayCheck(record, stored, rules) ==
  /\ rules.on
  /\ HasAccount(record)
  /\ ~record.refused
  /\ stored # None
  /\ stored.account = record.account
  /\ stored.clientKey = rules.clientKey

(***************************************************************************)
(* What each action leaves in the record                                   *)
(***************************************************************************)

AccountsOf(record) ==
  CASE record = None -> {}
    [] record # None /\ record.account # None ->
         record.formerAccounts \cup {record.account}
    [] OTHER -> IF Bug("purgeForgetsDisconnected") THEN {}
                ELSE record.formerAccounts
\* others: the records of the other members, a set.
PurgedAccounts(gone, others) ==
  {account \in AccountsOf(gone) :
     \/ Bug("purgeTakesHeldAccount")
     \/ \A other \in others : other.account # account}
FormerOf(record, now) == AccountsOf(record) \ {now}

AfterSignIn(record, account, issuer, now) ==
  [account |-> account, issuer |-> issuer,
   formerAccounts |-> FormerOf(record, account),
   refused |-> FALSE, lastGoodAt |-> now, exempt |-> FALSE]

AfterGood(record, now) ==
  IF Bug("goodAnswerNotNoted") THEN record
  ELSE [record EXCEPT !.lastGoodAt = now]

AfterRefusal(record) == [record EXCEPT !.refused = TRUE]

AfterDisconnect(record) ==
  IF record = None THEN None
  ELSE [record EXCEPT !.account = None, !.issuer = None,
          !.formerAccounts = IF Bug("disconnectForgets") THEN {}
                             ELSE FormerOf(record, None)]

AfterOwnerConnects(record, account, issuer) ==
  [account |-> account, issuer |-> issuer,
   formerAccounts |-> FormerOf(record, account),
   refused |-> Refused(record) /\ ~Bug("cardEndsPause"),
   lastGoodAt |-> 0, exempt |-> FALSE]

AfterAccountLeaves(record, account) ==
  LET mine == record.account = account IN
  [record EXCEPT
     !.account = IF mine /\ ~Bug("removedKeepsAccount") THEN None ELSE @,
     !.issuer = IF mine THEN None ELSE @,
     !.formerAccounts = @ \ {account}]

AfterExempt(record, now) ==
  [account |-> None, issuer |-> None,
   formerAccounts |-> IF Bug("markForgets") THEN {} ELSE FormerOf(record, None),
   refused |-> /\ Refused(record)
               /\ ~Bug("markForgetsRefusal")
               /\ ~Bug("markForgetsRefusalOfMember"),
   lastGoodAt |-> now, exempt |-> TRUE]

AfterMarkTaken(record) == [record EXCEPT !.exempt = FALSE]
=============================================================================
