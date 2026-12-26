---------------------------- MODULE DiscordServers ----------------------------
(***************************************************************************)
(* What the office knows of one Discord server over the bot's sessions,    *)
(* and what a member's Send does with it. The route is live at every step: *)
(* MessagingRoutes.tla has the route rules. See formal/messaging/README.md.*)
(***************************************************************************)
EXTENDS Naturals

\* BEGIN CONFORMANCE
\* What a Send does after these gateway events, by the draft's server:
\* <<events, outcome>> (supervisor.ts onEvent, replies.ts answer).
\*   named, notNamed: a READY that names the server, or does not
\*   listed: the server's list (GUILD_CREATE) after a READY that named it
\*   removed: the bot left the server (GUILD_DELETE)
\*   wait: as a bot that is not connected, the draft stays open
\*   refuse: "Not sent", the draft closes
SERVER_AT_SEND == {
  <<"noReady", "wait">>,
  <<"named", "wait">>, <<"notNamed", "refuse">>,
  <<"listed", "send">>, <<"listedOutage", "send">>,
  <<"listedRemoved", "refuse">>, <<"namedRemoved", "refuse">>,
  <<"namedReadyNotNamed", "refuse">>,
  <<"listedReadyNamed", "wait">>, <<"listedReadyNotNamed", "refuse">>
}
\* END CONFORMANCE

CONSTANTS
    Bugs,      \* defects put back (README "The Discord servers model")
    MaxSteps,  \* changes at Discord, drops and restarts per behaviour
    MaxTries   \* Sends of the draft

Bug(b) == b \in Bugs

VARIABLES
    inServer,  \* the truth: the bot is in the server
    outage,    \* the server is in an outage at Discord: its list does not come
    link,      \* the gateway connection is up
    word,      \* Discord's last word on the server: "none", "in" or "out"
    came,      \* the server's list came in this session
    know,      \* what the office holds: "none" (no session), "awaited",
               \* "listed" or "absent" (no entry)
    draft,     \* "open", "sent" or "closed"
    look,      \* what a Send in its lookup held before it, or "idle"
    bad,       \* the forbidden events that happened (tags)
    wit,       \* the witness events that happened (tags)
    tries, steps

vars == <<inServer, outage, link, word, came, know, draft, look, bad, wit,
          tries, steps>>

Init ==
  /\ inServer \in BOOLEAN
  /\ outage = FALSE
  /\ link = FALSE
  /\ word = "none"
  /\ came = FALSE
  /\ know = "none"
  /\ draft = "open"
  /\ look = "idle"
  /\ bad = {}
  /\ wit = {}
  /\ tries = 0
  /\ steps = 0

\* ---------------------------------------------------------------------------
\* What the office holds after each gateway event (supervisor.ts onEvent).

\* Bug emptyList (before task b917b72b): no server is known at READY. Bug
\* awaitAll: a server that READY does not name is awaited too. Bug
\* keptOverReady: the state of the last session stays.
AtReady(k, named) ==
  IF Bug("keptOverReady") /\ k # "none" THEN k
  ELSE IF named THEN (IF Bug("emptyList") THEN "absent" ELSE "awaited")
  ELSE IF Bug("awaitAll") THEN "awaited" ELSE "absent"

\* Bug goneStaysAwaited: a removal takes away only a server that was listed.
AtRemoved(k) ==
  IF Bug("goneStaysAwaited") /\ k = "awaited" THEN k ELSE "absent"

\* What a Send does with it (replies.ts botFor, placeOf).
Decide(k) ==
  CASE k \in {"none", "awaited"} -> "wait"
    [] k = "listed" -> "send"
    [] k = "absent" -> "refuse"

KnowAfter(events) ==
  CASE events = "noReady" -> "none"
    [] events = "named" -> AtReady("none", TRUE)
    [] events = "notNamed" -> AtReady("none", FALSE)
    [] events \in {"listed", "listedOutage"} -> "listed"
    [] events = "listedRemoved" -> AtRemoved("listed")
    [] events = "namedRemoved" -> AtRemoved(AtReady("none", TRUE))
    [] events = "namedReadyNotNamed" -> AtReady(AtReady("none", TRUE), FALSE)
    [] events = "listedReadyNamed" -> AtReady("listed", TRUE)
    [] events = "listedReadyNotNamed" -> AtReady("listed", FALSE)

ASSUME Bugs = {} =>
  \A row \in SERVER_AT_SEND : Decide(KnowAfter(row[1])) = row[2]

\* ---------------------------------------------------------------------------
\* Discord and the gateway.

Step == steps < MaxSteps /\ steps' = steps + 1

\* A fresh session, also right after another one. READY names the server when
\* the bot is in it, in an outage or not.
Ready ==
  /\ Step
  /\ link' = TRUE
  /\ word' = IF inServer THEN "in" ELSE "out"
  /\ came' = FALSE
  /\ know' = AtReady(know, inServer)
  /\ wit' = wit \cup (IF know = "listed" THEN {"readyAgain"} ELSE {})
  /\ UNCHANGED <<inServer, outage, draft, look, bad, tries>>

\* The server's list: after READY, or when the bot joined the server.
List ==
  /\ link /\ inServer /\ ~outage /\ ~came
  /\ word' = "in"
  /\ came' = TRUE
  /\ know' = "listed"
  /\ UNCHANGED <<inServer, outage, link, draft, look, bad, wit, tries, steps>>

\* The bot joins the server. Its list says so (List).
Join ==
  /\ Step /\ ~inServer
  /\ inServer' = TRUE
  /\ UNCHANGED <<outage, link, word, came, know, draft, look, bad, wit, tries>>

\* What the office learns when the bot is out of the server.
Removed ==
  /\ word' = "out"
  /\ came' = FALSE
  /\ know' = AtRemoved(know)

\* The bot leaves the server. With the connection down nobody tells the
\* office yet: a resume or the next READY does.
Leave ==
  /\ Step /\ inServer
  /\ inServer' = FALSE
  /\ IF link THEN Removed ELSE UNCHANGED <<word, came, know>>
  /\ wit' = wit \cup (IF link /\ know = "awaited" THEN {"leftAwaited"} ELSE {})
  /\ UNCHANGED <<outage, link, draft, look, bad, tries>>

\* An outage begins or ends. The office keeps what it holds.
Outage ==
  /\ Step
  /\ outage' = ~outage
  /\ UNCHANGED <<inServer, link, word, came, know, draft, look, bad, wit, tries>>

\* The connection drops. The office keeps the session's servers.
Drop ==
  /\ Step /\ link
  /\ link' = FALSE
  /\ UNCHANGED <<inServer, outage, word, came, know, draft, look, bad, wit, tries>>

\* The session goes on, and Discord sends what the drop hid.
Resume ==
  /\ ~link /\ know # "none"
  /\ link' = TRUE
  /\ IF ~inServer /\ word = "in" THEN Removed ELSE UNCHANGED <<word, came, know>>
  /\ UNCHANGED <<inServer, outage, draft, look, bad, wit, tries, steps>>

\* The gateway process ends, or the office restarts: no session is known.
ChildEnds ==
  /\ Step /\ know # "none"
  /\ link' = FALSE
  /\ word' = "none"
  /\ came' = FALSE
  /\ know' = "none"
  /\ UNCHANGED <<inServer, outage, draft, look, bad, wit, tries>>

\* ---------------------------------------------------------------------------
\* The member's Send. A thread that the office does not know is looked up over
\* REST first, and the answer comes from what the office holds after it.

Answer(k) ==
  LET o == Decide(k) IN
  /\ draft' = CASE o = "wait" -> "open"
                [] o = "send" -> "sent"
                [] o = "refuse" -> "closed"
  /\ bad' = bad
       \cup (IF o = "refuse" /\ word # "out" THEN {"closedWhileIn"} ELSE {})
       \cup (IF o = "wait" /\ word = "out" THEN {"waitsWhileOut"} ELSE {})
       \cup (IF o = "send" /\ ~came THEN {"postedUnlisted"} ELSE {})
  /\ wit' = wit
       \cup (IF o = "wait" /\ word = "in" THEN {"waited"} ELSE {})
       \cup (IF o = "send" /\ "waited" \in wit THEN {"sentAfterWait"} ELSE {})
       \cup (IF o = "refuse" THEN {"refused"} ELSE {})
       \cup (IF look # "idle" /\ look # k THEN {"changedInLookup"} ELSE {})

Press ==
  /\ draft = "open" /\ look = "idle" /\ tries < MaxTries
  /\ tries' = tries + 1
  /\ \/ Answer(know) /\ UNCHANGED look
     \/ /\ Decide(know) # "wait"
        /\ look' = know
        /\ UNCHANGED <<draft, bad, wit>>
  /\ UNCHANGED <<inServer, outage, link, word, came, know, steps>>

\* Bug noSecondLook: the answer comes from what the office held before.
LookupEnds ==
  /\ look # "idle"
  /\ Answer(IF Bug("noSecondLook") THEN look ELSE know)
  /\ look' = "idle"
  /\ UNCHANGED <<inServer, outage, link, word, came, know, tries, steps>>

Next ==
  \/ Ready \/ List \/ Join \/ Leave \/ Outage \/ Drop \/ Resume \/ ChildEnds
  \/ Press \/ LookupEnds

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
TypeOK ==
  /\ inServer \in BOOLEAN /\ outage \in BOOLEAN /\ link \in BOOLEAN
  /\ came \in BOOLEAN
  /\ word \in {"none", "in", "out"}
  /\ know \in {"none", "awaited", "listed", "absent"}
  /\ draft \in {"open", "sent", "closed"}
  /\ look \in {"idle", "listed", "absent"}

\* A Send closes the draft for its server only when Discord's last word is
\* that the bot is not in it.
ClosedOnlyWhenOut == "closedWhileIn" \notin bad
\* After that word, a Send never says that the bot is not connected.
OutIsRefused == "waitsWhileOut" \notin bad
\* A reply goes out only to a server whose list came in this session.
PostedOnlyListed == "postedUnlisted" \notin bad

\* Witnesses: each must be violated.
W_Waited == "waited" \notin wit
W_SentAfterWait == "sentAfterWait" \notin wit
W_Refused == "refused" \notin wit
W_LeftAwaited == "leftAwaited" \notin wit
W_ReadyAgain == "readyAgain" \notin wit
W_ChangedInLookup == "changedInLookup" \notin wit
===============================================================================
