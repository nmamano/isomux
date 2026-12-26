---------------------------- MODULE MessageChange ----------------------------
(***************************************************************************)
(* An agent's edit or delete of a message it posted on its Discord or      *)
(* Telegram route: who may change which message, the member's yes, and the *)
(* list that says what a message shows now. How a post goes out is in      *)
(* MessagingRoutes.tla. See formal/messaging/README.md.                    *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Bugs,      \* defects put back (README "Mutants")
    MaxAsks,   \* cards per behaviour
    MaxTries,  \* changes that leave for the app
    MaxSteps   \* route changes and restarts

Bug(b) == b \in Bugs

Agents == {"a1", "a2"}
Msgs == {"m1", "m2"}
\* One route. a1 posted m1 and a2 posted m2, each while the route was its own.
Author(m) == IF m = "m1" THEN "a1" ELSE "a2"
Old == "t0"
New == {"t1", "t2"}
Gone == "gone"
Slots == 1..MaxAsks
Kinds == {"edit", "delete"}

VARIABLES
    route,   \* [agent, mode, live, home]: home is FALSE when the messages are
             \* in a chat that the route does not cover any more
    shows,   \* message -> its text in the app, or Gone
    rec,     \* message -> [in, text, pend]: the list on disk
    ask,     \* slot -> the card
    fly,     \* the changes on their way to the app
    tries, steps,
    lost,    \* the cards with a press that ended with no answer
    hit,     \* the cards whose change reached the app
    bad,     \* the forbidden events that happened (tags)
    wit      \* the witness events that happened (tags)

vars == <<route, shows, rec, ask, fly, tries, steps, lost, hit, bad, wit>>

NoAsk == [st |-> "none", by |-> "a1", kind |-> "edit", msg |-> "m1",
          new |-> Old, old |-> Old, pend |-> {}, maybe |-> FALSE]

Init ==
  /\ route = [agent |-> "a1", mode |-> "ask", live |-> TRUE, home |-> TRUE]
  /\ shows = [m \in Msgs |-> Old]
  /\ rec = [m \in Msgs |-> [in |-> TRUE, text |-> Old, pend |-> {}]]
  /\ ask = [s \in Slots |-> NoAsk]
  /\ fly = {}
  /\ tries = 0
  /\ steps = 0
  /\ lost = {}
  /\ hit = {}
  /\ bad = {}
  /\ wit = {}

\* ---------------------------------------------------------------------------
\* The checks.

RouteOk(a) ==
  /\ route.agent = a /\ route.live /\ route.mode # "read"

Listed(a, m) ==
  /\ rec[m].in
  /\ a = Author(m) \/ Bug("noAuthor")

Free(m) == Bug("noLock") \/ \A f \in fly : f.msg # m

\* What the app shows is one of the texts on the card.
OnCard(k, m) == shows[m] \in ({k.old, k.new} \cup k.pend \cup {Gone})

\* The change leaves for the app. ask = 0: with no card.
Leave(a, kind, m, new, s) ==
  /\ tries < MaxTries
  /\ tries' = tries + 1
  /\ fly' = fly \cup {[id |-> tries, by |-> a, kind |-> kind, msg |-> m,
                       new |-> new, ask |-> s, at |-> "way",
                       before |-> rec[m].pend]}
  \* The write ahead.
  /\ rec' = IF kind = "edit" /\ ~Bug("noWriteAhead")
              THEN [rec EXCEPT ![m].pend = @ \cup {new}] ELSE rec
  /\ bad' = bad
       \cup (IF a # Author(m) THEN {"notOwn"} ELSE {})
       \cup (IF ~RouteOk(a) \/ ~route.home THEN {"offRoute"} ELSE {})
       \cup (IF route.mode = "ask" /\ s = 0 THEN {"noYes"} ELSE {})
       \cup (IF s # 0 /\ ~OnCard(ask[s], m) THEN {"notShown"} ELSE {})

\* ---------------------------------------------------------------------------
\* The agent.

ChangeNow(a, kind, m, new) ==
  /\ RouteOk(a) /\ Listed(a, m) /\ route.home /\ Free(m)
  /\ route.mode = "bot" \/ Bug("noAsk")
  /\ Leave(a, kind, m, new, 0)
  /\ wit' = wit \cup {"now"}
  /\ UNCHANGED <<route, shows, ask, steps, lost, hit>>

Draft(a, kind, m, new) ==
  /\ RouteOk(a) /\ Listed(a, m) /\ route.home /\ route.mode = "ask"
  /\ \E s \in Slots :
       /\ ask[s].st = "none"
       /\ \A k \in Slots : k < s => ask[k].st # "none"
       /\ ask' = [ask EXCEPT ![s] =
            [st |-> "open", by |-> a, kind |-> kind, msg |-> m,
             new |-> IF kind = "edit" THEN new ELSE Old, old |-> rec[m].text,
             pend |-> rec[m].pend, maybe |-> FALSE]]
  /\ wit' = wit \cup (IF rec[m].pend # {} THEN {"cardWithPending"} ELSE {})
  /\ UNCHANGED <<route, shows, rec, fly, tries, steps, lost, hit, bad>>

\* ---------------------------------------------------------------------------
\* The member's answer.

Pressed(s) == \E f \in fly : f.ask = s

SameText(k) ==
  LET r == rec[k.msg]
      own == IF k.kind = "edit" THEN {k.new} ELSE {}
  IN Bug("noTextCheck") \/ (r.text = k.old /\ r.pend \ own = k.pend \ own)

Passes(k) ==
  /\ RouteOk(k.by) \/ Bug("noCheckAtPress")
  /\ route.home \/ Bug("noPlaceCheck")
  /\ Listed(k.by, k.msg)
  /\ SameText(k)

Press(s) ==
  LET k == ask[s] IN
  /\ k.st = "open" /\ ~Pressed(s)
  /\ IF Passes(k)
       THEN /\ Free(k.msg)            \* else a 409, and the card stays
            /\ Leave(k.by, k.kind, k.msg, k.new, s)
            /\ ask' = [ask EXCEPT ![s].maybe = ~Bug("noMark")]
            /\ wit' = wit \cup (IF k.maybe THEN {"again"} ELSE {"pressed"})
       ELSE /\ ask' = [ask EXCEPT ![s].st = "refused"]
            /\ wit' = wit \cup
                 (IF ~RouteOk(k.by) THEN {"refusedRoute"} ELSE {})
                 \cup (IF RouteOk(k.by) /\ ~route.home THEN {"refusedPlace"} ELSE {})
                 \cup (IF ~SameText(k) THEN {"refusedText"} ELSE {})
            /\ UNCHANGED <<rec, fly, tries, bad>>
  /\ UNCHANGED <<route, shows, steps, lost, hit>>

\* "Don't edit", a dismiss or other words. The agent hears "not changed",
\* or "may have been changed" when an earlier press left a mark.
Decline(s) ==
  /\ ask[s].st = "open" /\ ~Pressed(s)
  /\ ask' = [ask EXCEPT ![s].st = IF ask[s].maybe THEN "maybe" ELSE "not"]
  /\ wit' = wit \cup (IF ask[s].maybe THEN {"mayHave"} ELSE {})
  /\ UNCHANGED <<route, shows, rec, fly, tries, steps, lost, hit, bad>>

\* ---------------------------------------------------------------------------
\* The app and its answer.

Set(f, at) == (fly \ {f}) \cup {[f EXCEPT !.at = at]}
After(f) == IF f.kind = "delete" THEN Gone ELSE f.new

Applied(f) ==
  /\ f.at = "way"
  /\ IF shows[f.msg] = Gone
       THEN fly' = Set(f, "gone") /\ UNCHANGED <<shows, hit, wit>>
       ELSE /\ fly' = Set(f, "did")
            /\ shows' = [shows EXCEPT ![f.msg] = After(f)]
            /\ wit' = wit \cup {f.kind}
            /\ hit' = hit \cup {f.ask}
  /\ UNCHANGED <<route, rec, ask, tries, steps, lost, bad>>

Refused(f) ==
  /\ f.at = "way"
  /\ fly' = Set(f, "refused")
  /\ UNCHANGED <<route, shows, rec, ask, tries, steps, lost, hit, bad, wit>>

Settle(s, st, maybe) ==
  IF s = 0 THEN ask
  ELSE [ask EXCEPT ![s].st = st, ![s].maybe = maybe]

\* The office has the app's answer and writes the list. `saved`: the write.
Answered(f, saved) ==
  LET m == f.msg
      done == f.at = "did" \/ (f.at = "gone" /\ f.kind = "delete")
      \* A delete, and an edit of a message that is gone: the record goes.
      out == f.at = "gone" \/ f.kind = "delete"
      earlier == IF Bug("refusedDropsAll") THEN {} ELSE f.before
  IN /\ f.at # "way"
     /\ fly' = fly \ {f}
     /\ rec' = IF ~saved THEN rec
               ELSE IF f.at = "refused"
                 THEN IF f.kind = "edit" THEN [rec EXCEPT ![m].pend = earlier] ELSE rec
               ELSE IF out THEN [rec EXCEPT ![m].in = FALSE]
               ELSE [rec EXCEPT ![m].text = f.new, ![m].pend = {}]
     /\ ask' = IF done THEN Settle(f.ask, "done", TRUE)
               ELSE IF f.at = "gone" THEN Settle(f.ask, "refused", TRUE)
               ELSE Settle(f.ask, "open", f.ask \in lost)  \* a known failure
     /\ wit' = wit \cup (IF saved THEN {} ELSE {"notSaved"})
                   \cup (IF f.at = "refused" THEN {"appRefused"} ELSE {})
     /\ UNCHANGED <<route, shows, tries, steps, lost, hit, bad>>

\* No answer in time. The app has the change, or never gets it.
Lost(f) ==
  /\ fly' = fly \ {f}
  /\ ask' = Settle(f.ask, "open", ~Bug("noMark"))
  /\ lost' = lost \cup {f.ask}
  /\ UNCHANGED <<route, shows, rec, tries, steps, hit, bad, wit>>

\* ---------------------------------------------------------------------------
\* The route and the office.

Step == steps < MaxSteps /\ steps' = steps + 1

RouteChange ==
  /\ Step
  /\ route' \in {[route EXCEPT !.agent = a] : a \in Agents}
          \cup {[route EXCEPT !.mode = d] : d \in {"ask", "bot", "read"}}
          \cup {[route EXCEPT !.live = FALSE], [route EXCEPT !.home = FALSE]}
  /\ route' # route
  /\ UNCHANGED <<shows, rec, ask, fly, tries, lost, hit, bad, wit>>

\* The changes on their way end with no answer; the files stay.
Restart ==
  /\ Step /\ fly # {}
  /\ fly' = {}
  /\ lost' = lost \cup {f.ask : f \in fly}
  /\ wit' = wit \cup {"restart"}
  /\ UNCHANGED <<route, shows, rec, ask, tries, hit, bad>>

Next ==
  \/ \E a \in Agents, kind \in Kinds, m \in Msgs, new \in New :
       \/ ChangeNow(a, kind, m, IF kind = "edit" THEN new ELSE Old)
       \/ Draft(a, kind, m, IF kind = "edit" THEN new ELSE Old)
  \/ \E s \in Slots : Press(s) \/ Decline(s)
  \/ \E f \in fly : Applied(f) \/ Refused(f) \/ Lost(f)
                    \/ Answered(f, TRUE) \/ Answered(f, FALSE)
  \/ RouteChange \/ Restart

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties.

\* An agent changes only a message that it posted.
OnlyOwn == "notOwn" \notin bad
\* ... on its own live route, in the chat the route covers.
OnLiveRoute == "offRoute" \notin bad
\* With the Send step on, nothing changes without the member's press.
AfterYes == "noYes" \notin bad
\* At a press, the message shows a text that the card showed.
AsShown == "notShown" \notin bad
\* What the list says a message may show is what it shows. (A gone message
\* may still be listed: the next change finds that out.)
ListIsTrue ==
  \A m \in Msgs : shows[m] # Gone /\ rec[m].in
    => shows[m] \in {rec[m].text} \cup rec[m].pend
\* "Not changed" is true: no press of that card reached the app.
NotIsTrue ==
  \A s \in Slots : ask[s].st = "not" => s \notin hit

TypeOK ==
  /\ route.agent \in Agents /\ route.mode \in {"ask", "bot", "read"}
  /\ \A m \in Msgs : shows[m] \in {Old, Gone} \cup New
  /\ \A s \in Slots : ask[s].st \in {"none", "open", "done", "refused", "not", "maybe"}

\* Witnesses: a step that must be reachable. Each is violated when it fires.
W_Now == "now" \notin wit
W_Pressed == "pressed" \notin wit
W_Again == "again" \notin wit
W_Edited == "edit" \notin wit
W_Deleted == "delete" \notin wit
W_CardWithPending == "cardWithPending" \notin wit
W_MayHave == "mayHave" \notin wit
W_RefusedRoute == "refusedRoute" \notin wit
W_RefusedPlace == "refusedPlace" \notin wit
W_RefusedText == "refusedText" \notin wit
W_AppRefused == "appRefused" \notin wit
W_NotSaved == "notSaved" \notin wit
W_Restart == "restart" \notin wit
=============================================================================
