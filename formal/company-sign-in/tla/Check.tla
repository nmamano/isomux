------------------------------- MODULE Check -------------------------------
(***************************************************************************)
(* Company sign-in, the check and the pause of one member, Anna:           *)
(* check.tla.ts in TLA+, with the same steps and rules under the same      *)
(* names. Each write, each answer of the provider and each restart is a    *)
(* step of its own, and a write can fail. mem is what the office knows,    *)
(* disk what it finds after a restart. The decisions are in Rules.tla.     *)
(* "Ghost" marks what the steps write down only for the rules: what the    *)
(* provider and the owners really did, apart from what the decisions made  *)
(* of it.                                                                  *)
(***************************************************************************)
EXTENDS Rules

CONSTANTS
  MAX_TICKS,      \* of 12 hours
  RESTARTS,
  FAILED_WRITES,
  SIGN_INS,
  CHECKS,
  SWITCHES,       \* the switch, each way
  NEW_CLIENTS,
  EVERYONE,       \* no group rule at first
  GROUP_RULES,    \* changes of the group rule
  OWNER_ACTS,     \* disconnect, revoke, the mark, each way
  ADMIN_LINKS,
  REQUESTS,       \* requests that wait between "allowed" and the write
  SECOND_SWITCHES, \* "Only company accounts", each way
  DAMAGE          \* links.json cannot be read, or an old backup

VARIABLES
  mem, disk,      \* [record, token, sessions, adminSession, link, apiToken]
  writes,         \* the writes that the current action still has to do. Only a
                  \* failed write or a restart comes between them
  signingIn,      \* a sign-in shows its session only when every write before it
                  \* is saved; the other actions change the memory first
  unreadable,
  ticks,
  rules,
  person,         \* at the provider: [active, inGroup]
  valid,          \* refresh tokens that still work
  minted,
  check,          \* waits for its answer: [sent, next, answer, fine, signIns].
                  \* next is the new token, which comes first; None when it came
                  \* or there is none. fine and signIns are ghosts: whether Anna
                  \* might enter then, and the sign-ins before it
  exchange,       \* a sign-in that came back: [token, groups, key]
  request,        \* allowed, and did not write yet
  adminLink,
  count,
  \* The rest is ghost. fact: what is true of Anna: [refused, covered,
  \* connected, mark, okAt, mustSignIn], covered a refusal under the mark. It
  \* is as good as saved when the record is.
  fact, savedFact,
  goneAt,         \* since when the provider would say no
  signIns,        \* sign-ins whose refresh token is saved
  sessionsMade,
  ending,         \* sessions that a refusal or a revoke ends
  ended,          \* the same, when that is saved
  adminIn,        \* Anna came in with an admin socket link
  tokenRefused,   \* the provider refused the refresh token itself
  mustStayOut,    \* and the office had the time to write that down: the token
                  \* is gone, or the record had its try
  lostAnswer,     \* a new token was lost
  wrong,          \* a check refused Anna, who might enter
  madeWhileClosed,
  letIn           \* signed in without the group

vars == <<mem, disk, writes, signingIn, unreadable, ticks, rules, person, valid,
          minted, check, exchange, request, adminLink, count, fact, savedFact,
          goneAt, signIns, sessionsMade, ending, ended, adminIn, tokenRefused,
          mustStayOut, lostAnswer, wrong, madeWhileClosed, letIn>>
\* Groups of variables that many steps leave alone.
world == <<ticks, person, valid, minted, goneAt>>
marks == <<lostAnswer, wrong, madeWhileClosed, letIn>>
calls == <<check, exchange, request>>
refusal == <<tokenRefused, mustStayOut>>

ACCOUNT == "acc-anna"
TICK == 12 \* hours

First ==
  [record |-> AfterSignIn(None, ACCOUNT, "idp", 0),
   token |-> [token |-> 0, account |-> ACCOUNT, clientKey |-> 0],
   sessions |-> {0}, adminSession |-> FALSE, link |-> FALSE, apiToken |-> TRUE]

Init ==
  /\ mem = First
  /\ disk = First
  /\ writes = <<>>
  /\ signingIn = None
  /\ unreadable = FALSE
  /\ ticks = 0
  /\ rules = [on |-> TRUE, onlyCompany |-> FALSE, issuer |-> "idp",
              clientKey |-> 0, groupsKey |-> "g0",
              allowedGroups |-> IF EVERYONE THEN None ELSE {"g0 users"},
              ownersGroup |-> None, autoMembers |-> FALSE]
  /\ person = [active |-> TRUE, inGroup |-> TRUE]
  /\ valid = {0}
  /\ minted = 0
  /\ check = None
  /\ exchange = None
  /\ request = None
  /\ adminLink = FALSE
  /\ count = [restarts |-> 0, failed |-> 0, signIns |-> 0, checks |-> 0,
              switches |-> 0, second |-> 0, clients |-> 0, groupRules |-> 0,
              acts |-> 0, links |-> 0, requests |-> 0, lostRefusals |-> 0]
  /\ fact = [refused |-> FALSE, covered |-> FALSE, connected |-> TRUE,
             mark |-> FALSE, okAt |-> 0, mustSignIn |-> FALSE]
  /\ savedFact = fact
  /\ goneAt = None
  /\ signIns = 0
  /\ sessionsMade = 0
  /\ ending = {}
  /\ ended = {}
  /\ adminIn = FALSE
  /\ tokenRefused = FALSE
  /\ mustStayOut = FALSE
  /\ lostAnswer = FALSE
  /\ wrong = FALSE
  /\ madeWhileClosed = FALSE
  /\ letIn = FALSE

now == ticks * TICK
Standing == StandingOf(mem.record, mem.token, rules, unreadable, now)
\* What a way in answers now, for the steps and for the rules.
Opens(way, fromAdminSocket) ==
  MayUse(way, Standing, mem.record, rules, fromAdminSocket)
ShutsOut == OnlyCompanyShutsOut(Standing, mem.record)
Idle == writes = <<>>
\* A claim has its own name for the group.
GroupsNow == IF person.inGroup THEN {rules.groupsKey \o " users"} ELSE {}
\* What the group rule of now says of these groups, apart from EntryOf.
Allowed(groups) ==
  IF rules.allowedGroups = None THEN TRUE ELSE rules.allowedGroups \subseteq groups
Hash == <<rules.clientKey, rules.groupsKey>>
MayEnter(p, r) == p.active /\ (p.inGroup \/ r.allowedGroups = None)

\* What the facts say, never what the decisions say.
Checked == rules.on /\ fact.connected
Stale == Checked /\ (fact.mustSignIn \/ now - fact.okAt >= HOLD_AFTER_HOURS)
Closed == unreadable \/ fact.refused \/ Stale

Change(office, order) == mem' = office /\ writes' = order

Refuse(dropToken) ==
  /\ ending' = mem.sessions
  /\ Change([mem EXCEPT !.token = IF dropToken THEN None ELSE @,
               !.record = AfterRefusal(@),
               !.sessions = IF Bug("sessionsNotEnded") THEN @ ELSE {},
               !.link = FALSE],
            (IF dropToken THEN <<"token">> ELSE <<>>)
              \o <<"record", "session", "ways">>)

\* A sign-in, the mark or a fresh start.
ForgetRefusal == tokenRefused' = FALSE /\ mustStayOut' = FALSE
IsRefused(record) == Refused(record) /\ ~Exempt(record)

(***************************************************************************)
(* The disk                                                                *)
(***************************************************************************)

\* <to> with one part of <from>.
WithPart(to, from, part) ==
  CASE part = "token" -> [to EXCEPT !.token = from.token]
    [] part = "record" -> [to EXCEPT !.record = from.record]
    [] part = "session" -> [to EXCEPT !.sessions = from.sessions,
                              !.adminSession = from.adminSession]
    [] part = "ways" -> [to EXCEPT !.link = from.link,
                           !.apiToken = from.apiToken]

write(saved) ==
  /\ ~Idle
  /\ ~saved => count.failed < FAILED_WRITES
  /\ IF saved /\ signingIn # None /\ Head(writes) = "token"
     THEN ForgetRefusal
     ELSE /\ mustStayOut' =
               \/ mustStayOut
               \/ /\ tokenRefused
                  /\ Head(writes) = "record" \/ (Head(writes) = "token" /\ saved)
          /\ UNCHANGED tokenRefused
  /\ IF ~saved
     THEN \* Nobody is signed in whose account was not saved. What the disk has
          \* already stays there: a newer token, or the record of a good sign-in.
          /\ count' = [count EXCEPT !.failed = @ + 1]
          /\ writes' = IF signingIn = None THEN Tail(writes) ELSE <<>>
          /\ signingIn' = None
          /\ UNCHANGED <<mem, disk, fact, savedFact, signIns, ending, ended>>
     ELSE LET part == Head(writes)
              signs == signingIn # None
              office == IF signs THEN WithPart(mem, signingIn, part) ELSE mem
              \* Without its token the member must sign in, also after a restart.
              gone == part = "token" /\ office.token = None /\ fact.connected
              \* The provider let Anna in just now, so the hold may end here
              \* already.
              newFact ==
                CASE signs /\ part = "token" ->
                       [fact EXCEPT !.mustSignIn = FALSE]
                  [] signs /\ part = "record" ->
                       [refused |-> FALSE, covered |-> FALSE,
                        connected |-> TRUE, mark |-> FALSE, okAt |-> now,
                        mustSignIn |-> FALSE]
                  [] ~signs /\ gone -> [fact EXCEPT !.mustSignIn = TRUE]
                  [] OTHER -> fact
              ends == part = "session" \/ (part = "record" /\ newFact.refused)
          IN
          /\ writes' = Tail(writes)
          /\ mem' = office
          /\ disk' = WithPart(disk, office, part)
          /\ signIns' = IF signs /\ part = "token" THEN signIns + 1 ELSE signIns
          /\ fact' = newFact
          /\ savedFact' =
               CASE part = "record" -> newFact
                 [] signs /\ part = "token" ->
                      [savedFact EXCEPT !.mustSignIn = FALSE]
                 [] ~signs /\ gone -> [savedFact EXCEPT !.mustSignIn = TRUE]
                 [] OTHER -> savedFact
          /\ ended' = IF ends THEN ended \cup ending ELSE ended
          /\ ending' = IF ends THEN {} ELSE ending
          /\ signingIn' = IF Len(writes) = 1 THEN None ELSE signingIn
          /\ UNCHANGED count
  /\ UNCHANGED <<unreadable, rules, adminLink, sessionsMade, adminIn, world,
                 marks, calls>>

\* The timer finds a token or a refusal that is not saved.
writeAgain ==
  LET TokenIn(office) ==
        IF office.token = None THEN None ELSE office.token.token
  IN
  /\ Idle
  /\ writes' = (IF TokenIn(mem) = TokenIn(disk) THEN <<>> ELSE <<"token">>)
                 \o (IF IsRefused(mem.record) /\ ~IsRefused(disk.record)
                     THEN <<"record", "session", "ways">> ELSE <<>>)
  /\ writes' # <<>>
  /\ UNCHANGED <<mem, disk, signingIn, unreadable, rules, adminLink, count,
                 fact, savedFact, signIns, sessionsMade, ending, ended, adminIn,
                 world, marks, calls, refusal>>

NoCalls == check' = None /\ exchange' = None /\ request' = None

restart ==
  LET wasRefused == IsRefused(disk.record) IN
  /\ count.restarts < RESTARTS
  /\ count' = [count EXCEPT !.restarts = @ + 1,
                 !.lostRefusals = IF fact.refused /\ ~savedFact.refused
                                  THEN @ + 1 ELSE @]
  \* Ends them again: the stop can have come before they were saved.
  /\ mem' = IF wasRefused /\ ~Bug("startKeepsSessions")
            THEN [disk EXCEPT !.sessions = {}, !.link = FALSE] ELSE disk
  /\ writes' = IF wasRefused THEN <<"session", "ways">> ELSE <<>>
  /\ fact' = savedFact
  /\ ending' = {}
  /\ adminIn' = FALSE
  /\ tokenRefused' = FALSE
  /\ signingIn' = None
  /\ NoCalls
  /\ UNCHANGED <<disk, unreadable, rules, adminLink, savedFact, signIns,
                 sessionsMade, ended, mustStayOut, world, marks>>

(***************************************************************************)
(* Time and the provider                                                   *)
(***************************************************************************)

theOffice ==
  <<mem, disk, writes, signingIn, unreadable, rules, adminLink, count, fact,
    savedFact, signIns, sessionsMade, ending, ended, adminIn, refusal>>

\* A call to the provider ends within seconds, so none waits for 12 hours.
tick ==
  /\ Idle
  /\ check = None
  /\ exchange = None
  /\ ticks < MAX_TICKS
  /\ ticks' = ticks + 1
  /\ UNCHANGED <<person, valid, minted, goneAt, theOffice, marks, calls>>

GoneAt(p, r) ==
  IF MayEnter(p, r) THEN None ELSE IF goneAt = None THEN now ELSE goneAt

itRemoves ==
  /\ person.active
  /\ person' = [person EXCEPT !.active = FALSE]
  /\ valid' = {}
  /\ goneAt' = GoneAt(person', rules)
  /\ UNCHANGED <<ticks, minted, theOffice, marks, calls>>

itChangesGroup ==
  /\ person' = [person EXCEPT !.inGroup = ~@]
  /\ goneAt' = GoneAt(person', rules)
  /\ UNCHANGED <<ticks, valid, minted, theOffice, marks, calls>>

(***************************************************************************)
(* The check                                                               *)
(***************************************************************************)

\* The provider answers with what it knows now; the answer arrives later.
checkSent ==
  LET sent == mem.token
      Sends(next, answer) ==
        check' = [sent |-> sent, next |-> next, answer |-> answer,
                  fine |-> MayEnter(person, rules), signIns |-> signIns]
      \* Without a rule for groups the office does not read them.
      read == rules.allowedGroups # None
  IN
  /\ Idle
  /\ check = None
  /\ count.checks < CHECKS
  /\ MayCheck(mem.record, mem.token, rules)
  /\ count' = [count EXCEPT !.checks = @ + 1]
  /\ IF ~person.active \/ sent.token \notin valid
     THEN /\ Sends(None, [kind |-> "refused", groups |-> {}, groupsKey |-> None])
          /\ UNCHANGED <<valid, minted>>
     ELSE /\ Sends([sent EXCEPT !.token = minted + 1],
                   [kind |-> "groups",
                    groups |-> IF read THEN GroupsNow ELSE {},
                    groupsKey |-> IF read THEN rules.groupsKey ELSE None])
          /\ minted' = minted + 1
          /\ valid' = (valid \ {sent.token}) \cup {minted + 1}
  /\ UNCHANGED <<mem, disk, writes, signingIn, unreadable, ticks, rules, person,
                 exchange, request, adminLink, fact, savedFact, goneAt, signIns,
                 sessionsMade, ending, ended, adminIn, marks, refusal>>

\* Its new token comes first, and is saved at once.
newTokenArrives ==
  /\ check # None
  /\ check.next # None
  /\ Idle
  /\ LET keep == KeepsNewToken(check.sent, mem.token) IN
     /\ check' = [check EXCEPT !.sent = IF keep THEN check.next ELSE @,
                               !.next = None]
     /\ IF keep THEN Change([mem EXCEPT !.token = check.next], <<"token">>)
                ELSE UNCHANGED <<mem, writes>>
  /\ UNCHANGED <<disk, signingIn, unreadable, rules, exchange, request,
                 adminLink, count, fact, savedFact, signIns, sessionsMade,
                 ending, ended, adminIn, world, marks, refusal>>

\* The rest of the answer. It can also stay away, before the token or after it.
checkAnswers(arrives) ==
  /\ check # None
  /\ Idle
  /\ arrives => check.next = None
  /\ LET answer == IF arrives THEN check.answer
                   ELSE [kind |-> "unknown", groups |-> {}, groupsKey |-> None]
         \* An answer is news only about the account, the client and the sign-in
         \* that it was asked for, and it never ends a refusal. It says nothing
         \* about a group rule that came after it was sent.
         news == /\ arrives
                 /\ rules.on
                 /\ fact.connected
                 /\ ~fact.refused
                 /\ check.sent.clientKey = rules.clientKey
                 /\ check.signIns = signIns
                 /\ \/ answer.kind # "groups"
                    \/ rules.allowedGroups = None
                    \/ answer.groupsKey = rules.groupsKey
         yes == answer.kind = "groups" /\ Allowed(answer.groups)
         result == SettleCheck(answer, check.sent, mem.token, mem.record, rules)
     IN
     /\ lostAnswer' = (lostAnswer \/ check.next # None)
     /\ fact' = CASE news /\ yes -> [fact EXCEPT !.okAt = now]
                  [] news /\ ~yes -> [fact EXCEPT !.refused = TRUE]
                  [] OTHER -> fact
     /\ adminIn' = (adminIn /\ ~(news /\ ~yes))
     /\ wrong' = (wrong \/ (news /\ ~yes /\ check.fine))
     /\ tokenRefused' =
          (tokenRefused \/ (news /\ answer.kind = "refused"))
     /\ CASE result.do = "good" ->
               /\ Change([mem EXCEPT !.record = AfterGood(@, now)], <<"record">>)
               /\ UNCHANGED ending
          [] result.do = "refuse" -> Refuse(result.dropToken)
          [] result.do \in {"cannot-tell", "ask-again", "nothing"} ->
               UNCHANGED <<mem, writes, ending>>
  /\ check' = None
  /\ UNCHANGED <<disk, signingIn, unreadable, rules, exchange, request,
                 adminLink, count, savedFact, signIns, sessionsMade, ended,
                 mustStayOut, madeWhileClosed, letIn, world>>

(***************************************************************************)
(* A sign-in with the company account                                      *)
(***************************************************************************)

signInComesBack ==
  /\ exchange = None
  /\ person.active
  /\ rules.on
  /\ count.signIns < SIGN_INS
  /\ count' = [count EXCEPT !.signIns = @ + 1]
  /\ minted' = minted + 1
  /\ valid' = valid \cup {minted + 1}
  /\ exchange' = [token |-> [token |-> minted + 1, account |-> ACCOUNT,
                             clientKey |-> rules.clientKey],
                  groups |-> GroupsNow, key |-> Hash]
  /\ UNCHANGED <<mem, disk, writes, signingIn, unreadable, ticks, rules, person,
                 check, request, adminLink, fact, savedFact, goneAt, signIns,
                 sessionsMade, ending, ended, adminIn, marks, refusal>>

signInSettles ==
  /\ exchange # None
  /\ Idle
  /\ ~unreadable
  /\ LET token == exchange.token
         groups == exchange.groups
         holds == HasAccount(mem.record) /\ mem.record.account = ACCOUNT
         result == SettleCallback("sign-in", exchange.key,
                     IF rules.on THEN Hash ELSE None,
                     EntryOf(groups, rules),
                     IF holds THEN Who("member", "anna", "account")
                              ELSE Who("new", None, None),
                     None)
         news == /\ fact.connected
                 /\ rules.on
                 /\ exchange.key = Hash
                 /\ ~Allowed(groups)
     IN
     /\ fact' = IF news THEN [fact EXCEPT !.refused = TRUE] ELSE fact
     /\ adminIn' = (adminIn /\ ~news)
     /\ CASE result.do = "refuse" /\ ~mem.record.refused ->
               /\ Refuse(FALSE)
               /\ UNCHANGED <<signingIn, sessionsMade, letIn>>
          [] result.do = "sign-in" ->
               /\ letIn' = (letIn \/ ~Allowed(groups))
               /\ signingIn' =
                    [mem EXCEPT !.token = token,
                       !.record = AfterSignIn(@, ACCOUNT, "idp", now),
                       !.sessions = @ \cup {sessionsMade + 1}]
               /\ sessionsMade' = sessionsMade + 1
               /\ writes' = <<"token", "record", "session">>
               /\ UNCHANGED <<mem, ending>>
          [] OTHER ->
               UNCHANGED <<mem, writes, ending, signingIn, sessionsMade, letIn>>
  /\ exchange' = None
  /\ UNCHANGED <<disk, unreadable, rules, check, request, adminLink, count,
                 savedFact, signIns, ended, lostAnswer, wrong, madeWhileClosed,
                 world, refusal>>

(***************************************************************************)
(* Requests that wait                                                      *)
(***************************************************************************)

requestAllowed(what) ==
  /\ request = None
  /\ count.requests < REQUESTS
  /\ mem.sessions # {}
  /\ Opens("session", FALSE)
  /\ count' = [count EXCEPT !.requests = @ + 1]
  /\ request' = what
  /\ UNCHANGED <<mem, disk, writes, signingIn, unreadable, rules, check,
                 exchange, adminLink, fact, savedFact, signIns, sessionsMade,
                 ending, ended, adminIn, world, marks, refusal>>

\* The step that writes asks again.
requestWrites ==
  /\ request # None
  /\ Idle
  /\ IF /\ mem.sessions # {}
        /\ Opens("session", FALSE) \/ Bug("writesWithoutAsking")
        /\ request = "link" => Opens("device-link", FALSE)
     THEN /\ madeWhileClosed' = (madeWhileClosed \/ Closed)
          /\ Change(IF request = "link" THEN [mem EXCEPT !.link = TRUE]
                                        ELSE [mem EXCEPT !.apiToken = TRUE],
                    <<"ways">>)
     ELSE UNCHANGED <<madeWhileClosed, mem, writes>>
  /\ request' = None
  /\ UNCHANGED <<disk, signingIn, unreadable, rules, check, exchange, adminLink,
                 count, fact, savedFact, signIns, sessionsMade, ending, ended,
                 adminIn, lostAnswer, wrong, letIn, world, refusal>>

linkUsed ==
  /\ mem.link
  /\ Idle
  /\ Opens("device-link", FALSE)
  /\ madeWhileClosed' = (madeWhileClosed \/ Closed)
  /\ sessionsMade' = sessionsMade + 1
  /\ Change([mem EXCEPT !.link = FALSE, !.sessions = @ \cup {sessionsMade + 1}],
            <<"ways", "session">>)
  /\ UNCHANGED <<disk, signingIn, unreadable, rules, adminLink, count, fact,
                 savedFact, signIns, ending, ended, adminIn, lostAnswer, wrong,
                 letIn, world, calls, refusal>>

(***************************************************************************)
(* Owners                                                                  *)
(***************************************************************************)

switchTo(on) ==
  /\ rules.on # on
  /\ Idle
  /\ count.switches < SWITCHES
  /\ count' = [count EXCEPT !.switches = @ + 1]
  \* The second switch goes off with the first.
  /\ rules' = [rules EXCEPT !.on = on, !.onlyCompany = on /\ @]
  /\ UNCHANGED <<mem, disk, writes, signingIn, unreadable, adminLink, fact,
                 savedFact, signIns, sessionsMade, ending, ended, adminIn, world,
                 marks, calls, refusal>>

onlyCompanyTo(on) ==
  /\ rules.on
  /\ rules.onlyCompany # on
  /\ ~unreadable
  /\ Idle
  /\ count.second < SECOND_SWITCHES
  /\ on => ~ShutsOut
  /\ count' = [count EXCEPT !.second = @ + 1]
  /\ rules' = [rules EXCEPT !.onlyCompany = on]
  /\ UNCHANGED <<mem, disk, writes, signingIn, unreadable, adminLink, fact,
                 savedFact, signIns, sessionsMade, ending, ended, adminIn, world,
                 marks, calls, refusal>>

newClient ==
  /\ Idle
  /\ count.clients < NEW_CLIENTS
  /\ count' = [count EXCEPT !.clients = @ + 1]
  /\ rules' = [rules EXCEPT !.clientKey = count.clients + 1]
  /\ UNCHANGED <<mem, disk, writes, signingIn, unreadable, adminLink, fact,
                 savedFact, signIns, sessionsMade, ending, ended, adminIn, world,
                 marks, calls, refusal>>

\* The owner chooses the group, or takes another claim with its own name for it.
groupRule(what) ==
  /\ Idle
  /\ count.groupRules < GROUP_RULES
  /\ what = "group" => rules.allowedGroups = None
  /\ count' = [count EXCEPT !.groupRules = @ + 1]
  /\ LET key == IF what = "claim" THEN "g1" ELSE rules.groupsKey IN
     rules' = [rules EXCEPT !.groupsKey = key,
                            !.allowedGroups = {key \o " users"}]
  /\ goneAt' = GoneAt(person, rules')
  /\ UNCHANGED <<mem, disk, writes, signingIn, unreadable, adminLink, fact,
                 savedFact, signIns, sessionsMade, ending, ended, adminIn, ticks,
                 person, valid, minted, marks, calls, refusal>>

Act ==
  /\ Idle
  /\ ~unreadable
  /\ count.acts < OWNER_ACTS
  /\ count' = [count EXCEPT !.acts = @ + 1]
  /\ UNCHANGED <<disk, signingIn, unreadable, rules, adminLink, savedFact,
                 signIns, sessionsMade, ended, world, marks, calls>>

disconnect ==
  /\ HasAccount(mem.record)
  /\ Act
  /\ fact' = [fact EXCEPT !.connected = FALSE, !.mustSignIn = FALSE]
  /\ Change([mem EXCEPT !.record = AfterDisconnect(@), !.token = None],
            <<"record", "token">>)
  /\ UNCHANGED <<ending, adminIn, refusal>>

revoke ==
  /\ Act
  /\ fact' = [fact EXCEPT !.connected = FALSE, !.mustSignIn = FALSE]
  /\ ending' = mem.sessions
  /\ adminIn' = FALSE
  /\ Change([mem EXCEPT !.record = AfterDisconnect(@), !.token = None,
               !.sessions = {}, !.adminSession = FALSE, !.link = FALSE],
            <<"session", "ways", "record", "token">>)
  /\ UNCHANGED refusal

Marked(f) == [f EXCEPT !.refused = FALSE, !.covered = f.refused \/ @,
                !.connected = FALSE, !.mark = TRUE, !.mustSignIn = FALSE]

exempt ==
  /\ ~Exempt(mem.record)
  /\ Act
  /\ fact' = Marked(fact)
  /\ ForgetRefusal
  /\ Change([mem EXCEPT !.record = AfterExempt(@, now), !.token = None],
            <<"record", "token">>)
  /\ UNCHANGED <<ending, adminIn>>

\* An owner marked the wrong person, or the guest gets a company account.
markTaken ==
  /\ Exempt(mem.record)
  /\ Act
  /\ ending' = IF fact.covered THEN mem.sessions ELSE ending
  /\ adminIn' = (adminIn /\ ~fact.covered)
  /\ fact' = [fact EXCEPT !.refused = fact.covered, !.covered = FALSE,
                          !.mark = FALSE]
  /\ LET record == AfterMarkTaken(mem.record) IN
     IF IsRefused(record)
     THEN Change([mem EXCEPT !.record = record, !.sessions = {}, !.link = FALSE],
                 <<"record", "session", "ways">>)
     ELSE Change([mem EXCEPT !.record = record], <<"record">>)
  /\ UNCHANGED refusal

\* The admin socket makes a link, and Anna uses it.
adminLinkMade ==
  /\ ~adminLink
  /\ count.links < ADMIN_LINKS
  /\ count' = [count EXCEPT !.links = @ + 1]
  /\ adminLink' = TRUE
  /\ UNCHANGED <<mem, disk, writes, signingIn, unreadable, rules, fact,
                 savedFact, signIns, sessionsMade, ending, ended, adminIn, world,
                 marks, calls, refusal>>

adminLinkUsed ==
  /\ adminLink
  /\ Idle
  /\ Opens("sign-in-link", TRUE)
  /\ adminLink' = FALSE
  /\ adminIn' = TRUE
  \* The mark cannot be saved while the records cannot be read.
  /\ IF unreadable
     THEN /\ Change([mem EXCEPT !.adminSession = TRUE], <<"session">>)
          /\ UNCHANGED <<fact, refusal>>
     ELSE /\ Change([mem EXCEPT !.record = AfterExempt(@, now), !.token = None,
                       !.adminSession = TRUE],
                    <<"record", "token", "session">>)
          /\ fact' = Marked(fact)
          /\ ForgetRefusal
  /\ UNCHANGED <<disk, signingIn, unreadable, rules, count, savedFact, signIns,
                 sessionsMade, ending, ended, world, marks, calls>>

(***************************************************************************)
(* Damage                                                                  *)
(***************************************************************************)

recordsDamaged ==
  /\ DAMAGE
  /\ Idle
  /\ unreadable' = TRUE
  /\ UNCHANGED <<mem, disk, writes, signingIn, rules, adminLink, count, fact,
                 savedFact, signIns, sessionsMade, ending, ended, adminIn, world,
                 marks, calls, refusal>>

\* The backup is the first day's; it holds no refresh token and no session.
backupRestored ==
  /\ DAMAGE
  /\ Idle
  /\ count.restarts < RESTARTS
  /\ count' = [count EXCEPT !.restarts = @ + 1]
  /\ disk' = [First EXCEPT !.token = None, !.sessions = {}]
  /\ mem' = disk'
  /\ unreadable' = FALSE
  \* The backup knows no refusal and no mark, and has no refresh token.
  /\ fact' = [refused |-> FALSE, covered |-> FALSE, connected |-> TRUE,
              mark |-> FALSE, okAt |-> 0, mustSignIn |-> TRUE]
  /\ savedFact' = fact'
  /\ ForgetRefusal
  /\ adminIn' = FALSE
  /\ NoCalls
  /\ UNCHANGED <<writes, signingIn, rules, adminLink, signIns, sessionsMade,
                 ending, ended, world, marks>>

startsEmpty ==
  /\ unreadable
  /\ Idle
  /\ mem.adminSession
  /\ unreadable' = FALSE
  \* It forgets who was refused; the page says so.
  /\ ForgetRefusal
  /\ fact' = [fact EXCEPT !.refused = FALSE, !.covered = FALSE,
                !.connected = FALSE, !.mark = FALSE, !.mustSignIn = FALSE]
  /\ Change([mem EXCEPT !.record = None, !.token = None], <<"record", "token">>)
  /\ UNCHANGED <<disk, signingIn, rules, adminLink, count, savedFact, signIns,
                 sessionsMade, ending, ended, adminIn, world, marks, calls>>

Next ==
  \/ \E saved \in BOOLEAN : write(saved)
  \/ writeAgain
  \/ restart
  \/ tick
  \/ itRemoves
  \/ itChangesGroup
  \/ checkSent
  \/ newTokenArrives
  \/ \E arrives \in BOOLEAN : checkAnswers(arrives)
  \/ signInComesBack
  \/ signInSettles
  \/ \E what \in {"link", "api-token"} : requestAllowed(what)
  \/ requestWrites
  \/ linkUsed
  \/ \E on \in BOOLEAN : switchTo(on)
  \/ \E on \in BOOLEAN : onlyCompanyTo(on)
  \/ newClient
  \/ \E what \in {"group", "claim"} : groupRule(what)
  \/ disconnect
  \/ revoke
  \/ exempt
  \/ markTaken
  \/ adminLinkMade
  \/ adminLinkUsed
  \/ recordsDamaged
  \/ backupRestored
  \/ startsEmpty

Spec == Init /\ [][Next]_vars

(***************************************************************************)
(* The rules                                                               *)
(***************************************************************************)

OTHER_WAYS == {"session", "app-session", "terminal", "api-token", "pairing",
  "pairing-code", "schedule", "scheduled-message", "webhook", "chat-bridge",
  "move-code", "push"}
AllShut(ways) == \A way \in ways : ~Opens(way, FALSE)
AllOpen(ways) == \A way \in ways : Opens(way, FALSE)
AllWays == LINKS_AND_CODES \cup OTHER_WAYS

\* Refused: nothing opens, also after a disconnect, a revoke or the switch, and
\* also for a session from the admin socket.
refusedIsOut ==
  fact.refused => AllShut(AllWays) /\ (unreadable \/ ~Opens("session", TRUE))
\* A refusal of the token holds although one write fails and the office restarts.
refusalStays == mustStayOut => ~Checked \/ AllShut(AllWays)
\* Whom the provider lets in no longer has no way in after a day, whatever
\* fails: a check, a write, the office itself.
goneInADay ==
  \/ goneAt = None
  \/ ~Checked
  \/ now - goneAt < HOLD_AFTER_HOURS
  \/ AllShut(AllWays)
\* Nobody is in for longer than a day on an old answer, or on a backup.
heldAfterADay == Stale => AllShut(AllWays)
\* The other direction: nobody is kept out for nothing. A failed write can leave
\* a record without its token, which is a hold.
openWhenGood == Closed \/ count.failed > 0 \/ AllOpen(OTHER_WAYS)
\* Links and codes work exactly for the members who sign in without an account.
linksWithoutAccount ==
  \/ Closed
  \/ count.failed > 0
  \/ IF rules.on /\ (fact.connected \/ (rules.onlyCompany /\ ~fact.mark))
     THEN AllShut(LINKS_AND_CODES) ELSE AllOpen(LINKS_AND_CODES)
\* "Only company accounts" waits for exactly the members whom it would leave
\* without a way to sign in.
secondSwitchWaits ==
  \/ count.failed > 0
  \/ ShutsOut <=> (~Closed /\ ~fact.connected /\ ~fact.mark)
\* Records that cannot be read let nobody in but the admin socket.
damageCloses == unreadable => AllShut(AllWays)
\* The admin socket always gets a person in, and they stay in.
adminLinkWorks == adminLink => Opens("sign-in-link", TRUE)
adminStaysIn == adminIn => count.failed > 0 \/ Opens("session", TRUE)
\* A session that a refusal or a revoke ended never works again, also when a
\* restart came before the sessions were saved. Left out: a failed write of the
\* sessions, then a sign-in and a restart before the next write.
endedStaysEnded ==
  \/ count.failed > 0
  \/ mem.sessions \cap ended = {}
  \/ ~Opens("session", FALSE)
\* A request that was allowed before the pause makes nothing after it.
nothingMadeWhileClosed == ~madeWhileClosed
\* A check refuses only a person whom the provider refuses, unless an answer or
\* a write was lost: then the refresh token is spent and the new one unknown.
refusedForAReason ==
  wrong => lostAnswer \/ count.failed > 0 \/ count.restarts > 0
signInNeedsGroup == ~letIn

(***************************************************************************)
(* States that must be possible (REACHED in models.ts)                    *)
(***************************************************************************)

NeverInOnSecondDay == ~(ticks = 3 /\ ~Closed /\ Opens("session", FALSE))
NeverInAfterRefusal ==
  ~(ended # {} /\ ~fact.refused /\ Opens("session", FALSE))
NeverPausedByNewList ==
  ~(count.groupRules > 0 /\ count.checks = 2 /\ fact.refused)
NeverLosesRefusal ==
  ~(count.lostRefusals > 0 /\ ~person.active /\ Opens("session", FALSE))
NeverHeldAfterLostRefusal ==
  ~(mustStayOut /\ ~fact.refused /\ ~mem.record.refused /\ Standing = "hold")
NeverCoveredKeepsLinks ==
  ~(fact.covered /\ rules.onlyCompany /\ Opens("sign-in-link", FALSE))
NeverSecondSwitchWaits == ~(ShutsOut /\ ~rules.onlyCompany)
NeverInWhileDamaged == ~(unreadable /\ adminIn)
=============================================================================
