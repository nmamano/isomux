--------------------------- MODULE MessagingRoutes ---------------------------
(***************************************************************************)
(* Messaging routes (WhatsApp, Discord and Telegram): outside messages to *)
(* the route's agent, the agent's replies, the member's Send step, and the *)
(* route changes, kills and member removals around them. See               *)
(* formal/messaging/README.md.                                             *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

\* BEGIN CONFORMANCE
\* Which of the route member's own identities may change a route (the Send
\* step, the prefix, the agent, the mode) and remove it, per app:
\* <<app, principal, op>> (whatsappRoutes, discordRoutes and telegramRoutes
\* update and delete). Principals: memberSession, memberToken, memberTokenNoEnv,
\* memberPrivAgent, memberOfficeAgent, memberStdAgent, memberChatAgent,
\* memberRun, memberApp, memberAppPriv (an app of the privileged agent).
WHO_MAY == {
  <<"wa", "memberSession", "update">>, <<"wa", "memberSession", "remove">>,
  <<"dc", "memberSession", "update">>, <<"dc", "memberSession", "remove">>,
  <<"dc", "memberPrivAgent", "update">>, <<"dc", "memberPrivAgent", "remove">>,
  <<"dc", "memberAppPriv", "update">>, <<"dc", "memberAppPriv", "remove">>,
  <<"tg", "memberSession", "update">>, <<"tg", "memberSession", "remove">>,
  <<"tg", "memberPrivAgent", "update">>, <<"tg", "memberPrivAgent", "remove">>,
  <<"tg", "memberAppPriv", "update">>, <<"tg", "memberAppPriv", "remove">>
}
\* The member's agents the reply route lets reply (messaging.reply).
REPLIERS == {"memberStdAgent", "memberOfficeAgent", "memberPrivAgent"}
\* What a reply does in each mode: <<app, mode, outcome>>.
REPLY_BY_MODE == {
  <<"wa", "ask", "draft">>, <<"wa", "direct", "send">>, <<"wa", "read", "refuse">>,
  <<"dc", "ask", "draft">>, <<"dc", "bot", "send">>, <<"dc", "read", "refuse">>,
  <<"tg", "ask", "draft">>, <<"tg", "bot", "send">>, <<"tg", "read", "refuse">>
}
\* What the member's Send does after a change to the draft's route or agent:
\* <<app, change, outcome>> (replies.ts answer).
SEND_AFTER == {
  <<"wa", "none", "send">>, <<"wa", "removed", "refuse">>,
  <<"wa", "readded", "refuse">>, <<"wa", "moved", "refuse">>,
  <<"wa", "movedBack", "send">>, <<"wa", "agentKilled", "refuse">>,
  <<"wa", "agentRevived", "refuse">>, <<"wa", "agentRevivedChecked", "refuse">>,
  <<"wa", "transferred", "refuse">>, <<"wa", "chatStop", "refuse">>,
  <<"wa", "sendStepOff", "send">>, <<"wa", "prefixSet", "send">>,
  <<"wa", "readOnly", "refuse">>,
  <<"dc", "none", "send">>, <<"dc", "removed", "refuse">>,
  <<"dc", "readded", "refuse">>, <<"dc", "moved", "refuse">>,
  <<"dc", "movedBack", "send">>, <<"dc", "agentKilled", "refuse">>,
  <<"dc", "agentRevived", "refuse">>, <<"dc", "agentRevivedChecked", "refuse">>,
  <<"dc", "transferred", "refuse">>, <<"dc", "chatStop", "refuse">>,
  <<"dc", "sendStepOff", "send">>, <<"dc", "prefixSet", "send">>,
  <<"dc", "readOnly", "refuse">>, <<"dc", "channelShadowed", "refuse">>,
  <<"tg", "none", "send">>, <<"tg", "removed", "refuse">>,
  <<"tg", "readded", "refuse">>, <<"tg", "moved", "refuse">>,
  <<"tg", "movedBack", "send">>, <<"tg", "agentKilled", "refuse">>,
  <<"tg", "agentRevived", "refuse">>, <<"tg", "agentRevivedChecked", "refuse">>,
  <<"tg", "transferred", "refuse">>, <<"tg", "chatStop", "refuse">>,
  <<"tg", "sendStepOff", "send">>, <<"tg", "prefixSet", "send">>,
  <<"tg", "readOnly", "refuse">>
}
\* What the Discord catch-up does at each event: <<event, outcome>>
\* (supervisor.ts onEvent, inbound.ts onReady, onGuild, onThread, flushAll).
\*   read: holds the covered channels and threads, and reads them
\*   restart: the reads that run feed nothing more; the server list reads
\*   wait: no delivery until the read ends; keep: the cursor stays
CATCH_UP == {
  <<"ready", "none">>, <<"readyInRead", "restart">>,
  <<"serverList", "read">>, <<"serverListAgain", "read">>,
  <<"threadNew", "none">>, <<"threadUnarchived", "read">>,
  <<"liveInRead", "wait">>, <<"readFailed", "note">>,
  <<"refusedWithNote", "note">>, <<"stopInRead", "keep">>
}
\* The answers to a draft that send it.
SEND_ANSWERS == {"send"}
\* END CONFORMANCE

CONSTANTS
    App,        \* "wa", "dc" or "tg"
    Bugs,       \* defects put back (README "Mutants")
    KnownGaps,  \* gaps the board tracks; a property excuses only these
    Limits,     \* documented limits switched on (README "Limits")
    Families,   \* which steps a model runs (README "Models")
    MOwner,     \* the route's member m is an office owner too
    MaxOut,     \* outside messages per behaviour
    MaxReplies, \* agent replies per behaviour
    MaxSteps,   \* office changes per behaviour
    NDrafts,    \* draft slots
    MaxTries    \* send tries per draft

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps
Limit(l) == l \in Limits
Fam(f) == f \in Families

\* ---------------------------------------------------------------------------
\* The office. m owns the routes; o is an office owner and the heir of a
\* removed member. a1 is m's agent, a2 is o's. c1 and c2 are chats
\* (WhatsApp, Telegram) or text channels (Discord). Route slot r1 starts on
\* c1 to a1 with the Send step on; slot r2 is free (a re-add of the same
\* chat).
Members == {"m", "o"}
Heir == "o"
Agents == {"a1", "a2"}
Chats == {"c1", "c2"}
Routes == {"r1", "r2"}
Drafts == 1..NDrafts
\* A text stands for all that a reply carries: its text and its files (tasks
\* cf48e9d0, 7ba3ea5d). The files are copied when the draft is made, the
\* card shows the copies, and the Send posts them; a draft never changes.
Texts == {"x1", "x2"}
Prefixes == {"p0", "p1"}
None == "none"
NoStep == [rt |-> None, field |-> None, v |-> None]
\* No counted message waits (pending).
NoMsg == <<>>

\* The reply modes (REPLY_BY_MODE). "ask" is the Send step; DirectModes
\* send at once; the rest refuse.
Modes == {row[2] : row \in {x \in REPLY_BY_MODE : x[1] = App}}
DirectModes == {row[2] : row \in {x \in REPLY_BY_MODE : x[1] = App /\ x[3] = "send"}}
AskModes == {row[2] : row \in {x \in REPLY_BY_MODE : x[1] = App /\ x[3] = "draft"}}

\* Who answers a draft: <<kind, member>>. Only "session" of the draft's
\* member passes (asks handler draftAnswerer).
AnswerKinds == {"session", "token", "privAgent", "stdAgent", "run", "app"}
Answerers == AnswerKinds \X Members

\* Who changes or removes a route of m (WHO_MAY). Every principal but m's
\* session is a delegate: the README's limit "delegate" lets one act.
AllPrincipals == {"memberSession", "memberToken", "memberTokenNoEnv",
                  "memberPrivAgent", "memberOfficeAgent", "memberStdAgent",
                  "memberChatAgent", "memberRun", "memberApp", "memberAppPriv"}
Allowed(p, op) == <<App, p, op>> \in WHO_MAY
Delegate(p) == p # "memberSession"
\* The truth behind "modeByOther", apart from WHO_MAY: the member's session,
\* or on Discord and Telegram the member's privileged agent or its app acting
\* for them (docs/security-audit.md 4.8 to 4.10).
ActsForMember(p) ==
  p = "memberSession"
  \/ (App \in {"dc", "tg"} /\ p \in {"memberPrivAgent", "memberAppPriv"})
MayDo(p, op) ==
  \/ Allowed(p, op) /\ (Delegate(p) => Limit("delegate"))
  \/ Bug("updateAnyone")
  \/ (Bug("tokenUpdates") /\ App \in {"dc", "tg"} /\ p = "memberToken")

\* The identity an agent at this access acts as on the reply route.
ReplierOf(acc) == IF acc = "chat" THEN "memberChatAgent" ELSE "memberStdAgent"

AnswerTypes == {"send", "dontSend", "words", "dismiss", "postpone", "rewrite"}

VARIABLES
    phase,    \* member -> "live" | "passed" | "msgGone" | "gone"
    manager,  \* agent -> member
    alive,    \* agent -> live (FALSE once killed)
    access,   \* agent -> "standard" | "chat"
    route,    \* slot -> the route record
    unfit,    \* slot -> its agent became unfit since its last update (ghost)
    pending,  \* chat -> NoMsg, or what took a counted message (Took)
    missed,   \* chat -> a message no burst has: "none", "posted", "under"
              \* when a newer live message waits in the chat's burst, or
              \* "noted" when the next delivery says that it is missing
    gate,     \* the Discord gateway: its state, the chats this session's
              \* catch-up reads (held) and those an older one still holds
              \* (old): neither flushes
    draft,    \* slot -> the draft record
    ring,     \* <<draft, where>>: a draft whose reply went out, "disk" in
              \* the persistent sent ring, "memory" when its write failed
    dedup,    \* drafts the WhatsApp bridge or Discord's nonce remembers
    unsure,   \* drafts whose last send try may or may not have gone out
    excused,  \* drafts whose dedup memory was lost while unsure
    out,      \* draft -> how many times its reply went out
    told,     \* draft -> what the agent read: None, "sent", "notsent",
              \* "maybe", "went"
    stepAsk,  \* a messaging-route step ask: None or the change it proposes
    bad,      \* the forbidden events that happened (tags)
    wit,      \* the witness events that happened (tags)
    nOut, nReplies, steps

vars == <<phase, manager, alive, access, route, unfit, pending, missed, gate,
          draft, ring, dedup, unsure, excused, out, told, stepAsk, bad, wit,
          nOut, nReplies, steps>>

NoDraft == [st |-> "none", agent |-> "a1", route |-> "r1", member |-> "m",
            chat |-> "c1", text |-> "x1", chan |-> "c1", seen |-> None,
            early |-> FALSE, fly |-> 0, tries |-> 0, maybe |-> FALSE,
            mine |-> FALSE]
InitCovers == IF App = "dc" THEN {"c1", "c2"} ELSE {"c1"}
R1 == [ex |-> TRUE, member |-> "m", chat |-> "c1", agent |-> "a1",
       mode |-> "ask", prefix |-> "p0", modeWriter |-> "member",
       prefixWriter |-> "member", dead |-> FALSE,
       covers |-> InitCovers]
NoRoute == [R1 EXCEPT !.ex = FALSE]

Init ==
  /\ phase = [x \in Members |-> "live"]
  /\ manager = [a \in Agents |-> IF a = "a1" THEN "m" ELSE "o"]
  /\ alive = [a \in Agents |-> TRUE]
  /\ access = [a \in Agents |-> "standard"]
  /\ route = [r \in Routes |-> IF r = "r1" THEN R1 ELSE NoRoute]
  /\ unfit = [r \in Routes |-> FALSE]
  /\ pending = [c \in Chats |-> NoMsg]
  /\ missed = [c \in Chats |-> "none"]
  /\ gate = [st |-> "up", held |-> {}, old |-> {}]
  /\ draft = [d \in Drafts |-> NoDraft]
  /\ ring = {}
  /\ dedup = {}
  /\ unsure = {}
  /\ excused = {}
  /\ out = [d \in Drafts |-> 0]
  /\ told = [d \in Drafts |-> None]
  /\ stepAsk = NoStep
  /\ bad = {}
  /\ wit = {}
  /\ nOut = 0
  /\ nReplies = 0
  /\ steps = 0

\* ---------------------------------------------------------------------------
\* The live checks (routes.ts agentProblem, check).

IsOwner(x) == x = "o" \/ (x = "m" /\ MOwner /\ phase["m"] # "gone")

\* Why route r cannot reach its agent, or None, given the agents' managers,
\* liveness and access. The code has one such function: check() and the mark
\* at a change (checkAgent) both call it.
ProblemIn(r, mgr, alv, acc) ==
  LET a == route[r].agent IN
  IF ~alv[a] /\ ~Bug("noKillCheck") THEN "agent_gone"
  ELSE IF mgr[a] # route[r].member /\ ~IsOwner(route[r].member)
          /\ ~Bug("ownerNotChecked")
    THEN "agent_not_yours"
  ELSE IF acc[a] = "chat" /\ ~Bug("chatStopIgnored") THEN "agent_chat_only"
  ELSE None

\* Why route r cannot reach its agent now, or None.
Problem(r) == ProblemIn(r, manager, alive, access)

\* Whether a's live fit would refuse a route of member x to it.
Unfit(x, a) ==
  ~alive[a] \/ (manager[a] # x /\ ~IsOwner(x)) \/ access[a] = "chat"

\* The route that takes a message of chat c: forChat / forPlace (the stored
\* dead mark, not a fresh check), while the member's bridge or gateway runs.
RouteFor(c) ==
  {r \in Routes : route[r].ex /\ ~route[r].dead /\ c \in route[r].covers
                  /\ (phase[route[r].member] \in {"live", "passed"}
                      \/ Bug("keepRoutes"))}

\* check(): a problem marks the route dead (lazily: only when it runs).
MarkDead(r) ==
  route' = [route EXCEPT ![r].dead = (route[r].dead \/ Problem(r) # None)]

\* The truth an enqueue or a send is judged against: route r exists, covers
\* c, its member is not being removed, and its agent may take it now. It is
\* written apart from the guards (Problem, RouteFor, SendOk), so a defect in
\* a guard does not move the truth with it.
OfficeOwnerNow(x) == x = "o" \/ (x = "m" /\ MOwner /\ phase["m"] # "gone")
RouteOk(r, c) ==
  LET a == route[r].agent
      x == route[r].member
  IN /\ route[r].ex
     /\ c \in route[r].covers
     /\ phase[x] \in {"live", "passed"}
     /\ alive[a]
     /\ (manager[a] = x \/ OfficeOwnerNow(x))
     /\ access[a] # "chat"

\* ---------------------------------------------------------------------------
\* Inbound: an outside message is counted while a live route takes it, and
\* its burst flushes later to the route that takes it then. On Telegram there
\* is no burst: the count is the first lookup of the chat's route, and the
\* flush is the second lookup, after the download of the message's file
\* (telegram/inbound.ts).

\* What took the message at the count: on Telegram the route and its agent
\* (Bug staleRoute delivers there), else only that it counted.
Took(c) ==
  IF App = "tg"
    THEN LET r == CHOOSE rr \in RouteFor(c) : TRUE IN <<r, route[r].agent>>
    ELSE <<"counted">>

Outside(c) ==
  /\ Fam("in")
  /\ nOut < MaxOut
  /\ nOut' = nOut + 1
  /\ IF App = "dc" /\ gate.st # "up"
       THEN \* down, or up with no server list yet: the place is unknown
            /\ missed' = [missed EXCEPT ![c] = "posted"]
            /\ UNCHANGED <<pending, wit>>
       ELSE /\ pending' = [pending EXCEPT ![c] =
                 IF pending[c] = NoMsg /\ RouteFor(c) # {} THEN Took(c)
                 ELSE pending[c]]
            \* A route marked dead whose agent fits again drops the message.
            /\ wit' = wit \cup
                 (IF RouteFor(c) = {} /\ \E r \in Routes :
                       route[r].ex /\ route[r].dead /\ RouteOk(r, c)
                    THEN {"staysDead"} ELSE {})
            /\ missed' = [missed EXCEPT ![c] =
                 IF missed[c] = "posted" /\ RouteFor(c) # {} THEN "under"
                 ELSE missed[c]]
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, gate, draft,
                 ring, dedup, unsure, excused, out, told, stepAsk, bad,
                 nReplies, steps>>

\* An enqueue to route r's agent of a message of chat c: the tags it earns.
EnqueueBad(r, c) ==
  (IF RouteOk(r, c) THEN {} ELSE {"wrongAgent"})
  \cup (IF unfit[r] THEN {"silentRevive"} ELSE {})
  \cup (IF Bug("bareText") THEN {"unmarked"} ELSE {})

\* Bug staleRoute (Telegram before task ee00e85a): the message goes to the
\* route and agent of the first lookup, with no second lookup after the
\* download. An enqueue to a killed agent fails.
StaleBad(c) ==
  LET r == pending[c][1]
      a == pending[c][2]
  IN IF ~alive[a] THEN {}
     ELSE IF RouteOk(r, c) /\ route[r].agent = a THEN {} ELSE {"wrongAgent"}

\* A delivery of chat c while an older message was neither read nor noted.
SkipBad(c) == IF missed[c] = "under" THEN {"skipped"} ELSE {}

\* Whether a flush of chat c now makes a delivery. Without one the cursor and
\* the note stay.
Delivers(c) ==
  \E r \in RouteFor(c) : Problem(r) = None \/ Bug("noFlushCheck")

\* The burst flushes to the route that takes the chat now, after check().
\* The delivery moves the chat's cursor to its newest message: a missed one
\* below it is never read again ("skipped"). A chat whose catch-up runs does
\* not flush. Between READY and the server list the place is unknown: the
\* burst goes, the cursor stays, and the catch-up reads the message again.
Flush(c) ==
  /\ Fam("in")
  /\ pending[c] # NoMsg
  /\ c \notin gate.held \cup gate.old
  /\ pending' = [pending EXCEPT ![c] = NoMsg]
  /\ IF Bug("staleRoute") /\ App = "tg"
       THEN /\ bad' = bad \cup StaleBad(c)
            /\ wit' = wit \cup {"flush"}
            /\ UNCHANGED route
     ELSE IF RouteFor(c) = {} \/ gate.st = "ready"
       THEN UNCHANGED <<route, bad, wit>>
       ELSE \E r \in RouteFor(c) :
              IF Problem(r) = None \/ Bug("noFlushCheck")
                THEN /\ bad' = bad \cup EnqueueBad(r, c) \cup SkipBad(c)
                     /\ wit' = wit \cup {"flush"} \cup
                          (IF unfit[r] THEN {"silentFlush"} ELSE {}) \cup
                          (IF missed[c] = "noted" THEN {"noted"} ELSE {})
                     /\ UNCHANGED route
                ELSE /\ MarkDead(r)
                     /\ UNCHANGED <<bad, wit>>
  /\ missed' = [missed EXCEPT ![c] =
       IF gate.st = "ready" THEN "posted"
       ELSE IF Delivers(c)
         THEN IF missed[c] \in {"under", "noted"} THEN "none" ELSE missed[c]
       ELSE IF missed[c] = "under" THEN "posted" ELSE missed[c]]
  /\ UNCHANGED <<phase, manager, alive, access, unfit, gate, draft,
                 ring, dedup, unsure, excused, out, told, stepAsk, nOut,
                 nReplies, steps>>

\* Discord: the delivery of a burst with a note is not made (the agent's
\* queue is full, the check fails). The burst goes, the note stays for the
\* chat's next delivery. Bug noteLost drops it.
FlushRefused(c) ==
  /\ Fam("in") /\ App = "dc" /\ gate.st # "ready"
  /\ pending[c] # NoMsg /\ missed[c] = "noted"
  /\ c \notin gate.held \cup gate.old
  /\ pending' = [pending EXCEPT ![c] = NoMsg]
  /\ missed' = [missed EXCEPT ![c] = IF Bug("noteLost") THEN "posted" ELSE @]
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, gate, draft,
                 ring, dedup, unsure, excused, out, told, stepAsk, bad, wit,
                 nOut, nReplies, steps>>

\* Discord: the gateway drops and comes back with a fresh session. READY
\* names each server without its channels; the server list comes after it
\* (GUILD_CREATE), and only then the office knows a message's place. The
\* server list starts the catch-up: it holds each covered chat, reads what it
\* missed over REST, and feeds it through the same burst as a live message.
\* While the gateway is down the office keeps the old list, so a burst still
\* flushes. A drop between READY and the list changes nothing here: the next
\* READY finds the places as unknown as this one ("ready" stands for both).
Disconnect ==
  /\ Fam("gateway") /\ App = "dc" /\ gate.st = "up"
  /\ gate' = [gate EXCEPT !.st = "down"]
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending, missed,
                 draft, ring, dedup, unsure, excused, out, told, stepAsk, bad,
                 wit, nOut, nReplies, steps>>

\* The cursor moves over what the office saw live, at READY and at the office
\* stop, so that chatter is not read again. It passes a missed message only
\* on a chat that is held or has a note: the code skips those (Bugs seenHeld
\* and seenNoted).
SeenBad ==
  IF \/ Bug("seenHeld")
        /\ \E c \in gate.held \cup gate.old : missed[c] = "under"
     \/ Bug("seenNoted") /\ \E c \in Chats : missed[c] = "noted"
    THEN {"skipped"} ELSE {}

\* The office stops. Every burst flushes first (the Flush steps before this
\* one), but a chat whose catch-up runs, or whose place is unknown, keeps its
\* cursor: the next session reads its messages again. A note is only in
\* memory, so its chat keeps its cursor too. Bug forceFlush delivers the held
\* bursts.
OfficeStop ==
  /\ Fam("gateway") /\ App = "dc" /\ gate.st # "down"
  /\ \A c \in Chats : \/ pending[c] = NoMsg \/ gate.st = "ready"
                      \/ c \in gate.held \cup gate.old
  /\ gate' = [st |-> "down", held |-> {}, old |-> {}]
  /\ pending' = [c \in Chats |-> NoMsg]
  /\ missed' = [c \in Chats |->
                  IF pending[c] # NoMsg \/ missed[c] # "none" THEN "posted"
                  ELSE "none"]
  /\ bad' = bad \cup SeenBad
       \cup (IF Bug("forceFlush") /\ gate.st = "up"
               THEN UNION {SkipBad(c) :
                      c \in {cc \in gate.held : RouteFor(cc) # {}}}
               ELSE {})
  /\ wit' = wit \cup (IF \E c \in gate.held : missed[c] = "under"
                        THEN {"stopHeld"} ELSE {})
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, draft, ring,
                 dedup, unsure, excused, out, told, stepAsk, nOut, nReplies,
                 steps>>

\* A catch-up that still runs feeds nothing more; its holds go as its reads
\* end (OldReadEnds).
Ready ==
  /\ Fam("in") /\ App = "dc" /\ gate.st = "down"
  /\ gate' = [st |-> "ready", held |-> {}, old |-> gate.old \cup gate.held]
  /\ bad' = bad \cup SeenBad
  /\ wit' = wit \cup (IF gate.held # {} THEN {"readyAgain"} ELSE {})
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending, missed,
                 draft, ring, dedup, unsure, excused, out, told, stepAsk,
                 nOut, nReplies, steps>>

\* A read of an older session ends. Bug oldReleases: it takes the new
\* session's hold away too.
OldReadEnds(c) ==
  /\ Fam("in") /\ App = "dc" /\ c \in gate.old
  /\ gate' = [gate EXCEPT !.old = @ \ {c},
                          !.held = IF Bug("oldReleases") THEN @ \ {c} ELSE @]
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending, missed,
                 draft, ring, dedup, unsure, excused, out, told, stepAsk, bad,
                 wit, nOut, nReplies, steps>>

\* The server list. A chat no live route takes drops what it missed, as a
\* live message. Bug catchupAtReady: the catch-up ran at READY, on an empty
\* list, and read no chat. Bug noHold: the reads run with no hold.
ServerList ==
  /\ Fam("in") /\ App = "dc" /\ gate.st = "ready"
  /\ gate' = [gate EXCEPT !.st = "up",
                !.held = IF Bug("catchupAtReady") \/ Bug("noHold") THEN {}
                         ELSE {c \in Chats : RouteFor(c) # {}}]
  /\ missed' = [c \in Chats |-> IF RouteFor(c) = {} THEN "none" ELSE missed[c]]
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending,
                 draft, ring, dedup, unsure, excused, out, told, stepAsk, bad,
                 wit, nOut, nReplies, steps>>

\* One chat's read ends. A read that failed, or stopped at its limits, leaves
\* a note for the chat's next delivery; a complete one ends an older note.
\* Bug silentFail: a failed read leaves none.
CatchUp(c) ==
  /\ Fam("in") /\ App = "dc"
  /\ c \in gate.held \/ (Bug("noHold") /\ gate.st = "up" /\ missed[c] # "none")
  /\ gate' = [gate EXCEPT !.held = @ \ {c}]
  /\ \/ /\ missed' = [missed EXCEPT ![c] = "none"]
        /\ IF Bug("catchupNoCheck")
             THEN \* the catch-up enqueues what it read at once, unchecked
                  /\ bad' = bad \cup
                       (IF missed[c] = "none" THEN {}
                        ELSE UNION {EnqueueBad(r, c) :
                               r \in {rr \in Routes : route[rr].ex
                                        /\ c \in route[rr].covers}})
                  /\ UNCHANGED pending
             ELSE /\ pending' = [pending EXCEPT ![c] =
                       IF pending[c] = NoMsg /\ missed[c] # "none"
                          /\ RouteFor(c) # {}
                         THEN Took(c) ELSE pending[c]]
                  /\ UNCHANGED bad
        /\ wit' = wit \cup (IF missed[c] # "none" /\ RouteFor(c) # {}
                              THEN {"catchup"} ELSE {})
                      \cup (IF missed[c] = "under" /\ RouteFor(c) # {}
                              THEN {"heldLive"} ELSE {})
     \/ /\ missed[c] # "none"
        /\ missed' = [missed EXCEPT ![c] =
                         IF Bug("silentFail") THEN @ ELSE "noted"]
        /\ UNCHANGED <<pending, bad, wit>>
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, draft, ring,
                 dedup, unsure, excused, out, told, stepAsk, nOut, nReplies,
                 steps>>

\* ---------------------------------------------------------------------------
\* Replies (messaging.reply): rowMember, the live check, the mode, then a
\* draft (ask) or a send at once.

RowMember(a, r) ==
  /\ route[r].ex
  /\ route[r].agent = a
  /\ (route[r].member = manager[a] \/ IsOwner(route[r].member))
  /\ phase[route[r].member] # "gone"

FreeDraft == {d \in Drafts : draft[d].st = "none"}

Reply(a, r, t, ch) ==
  /\ Fam("reply")
  /\ nReplies < MaxReplies
  /\ nReplies' = nReplies + 1
  /\ alive[a] /\ ReplierOf(access[a]) \in REPLIERS     \* the route guard
  /\ RowMember(a, r)
  /\ ch \in route[r].covers
  /\ IF route[r].dead \/ Problem(r) # None
       THEN /\ MarkDead(r)
            /\ UNCHANGED <<draft, bad, wit>>
       ELSE IF route[r].mode \notin AskModes \cup DirectModes
       THEN UNCHANGED <<route, draft, bad, wit>>
       ELSE IF route[r].mode \in AskModes /\ ~Bug("directIgnoresMode")
       THEN /\ FreeDraft # {}
            /\ \E d \in FreeDraft :
                 draft' = [draft EXCEPT ![d] =
                   [st |-> "open", agent |-> a, route |-> r,
                    member |-> route[r].member, chat |-> route[r].chat,
                    text |-> t, chan |-> ch, seen |-> None, early |-> FALSE,
                    fly |-> 0, tries |-> 0, maybe |-> FALSE, mine |-> FALSE]]
            /\ UNCHANGED <<route, bad, wit>>
       ELSE \* a send at once
            /\ bad' = bad
                 \cup (IF route[r].mode \in DirectModes THEN {} ELSE {"directOnAsk"})
                 \cup (IF RouteOk(r, ch) THEN {} ELSE {"startDead"})
                 \cup (IF unfit[r] THEN {"silentRevive"} ELSE {})
                 \cup (IF route[r].modeWriter = "member" /\ route[r].prefixWriter = "member"
                          THEN {} ELSE {"delegated"})
            /\ wit' = wit \cup {"direct"}
            /\ UNCHANGED <<route, draft>>
  /\ UNCHANGED <<phase, manager, alive, access, unfit, pending, missed, gate,
                 ring, dedup, unsure, excused, out, told, stepAsk, nOut, steps>>

\* ---------------------------------------------------------------------------
\* The member's card and answers (asks handler answerable + answerDraft,
\* replies.ts answer).

\* The card shows the draft's text as it is now.
Render(d) ==
  /\ Fam("drafts")
  /\ draft[d].st = "open"
  /\ draft[d].seen # draft[d].text
  /\ draft' = [draft EXCEPT ![d].seen = draft[d].text]
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending, missed,
                 gate, ring, dedup, unsure, excused, out, told, stepAsk, bad,
                 wit, nOut, nReplies, steps>>

\* Bug editDraft: the agent changes an open draft (the server refuses it).
EditDraft(d, t) ==
  /\ Fam("drafts") /\ Bug("editDraft")
  /\ draft[d].st = "open" /\ draft[d].text # t
  /\ draft' = [draft EXCEPT ![d].text = t]
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending, missed,
                 gate, ring, dedup, unsure, excused, out, told, stepAsk, bad,
                 wit, nOut, nReplies, steps>>

Answerer(who, d) ==
  /\ who = <<"session", draft[d].member>>
  /\ phase[draft[d].member] # "gone"

\* The truth behind "noPress" and "answeredByOther", apart from the guard:
\* the caller is a session, of the draft's member, who is still a member.
MembersOwnTap(who, d) ==
  who[1] = "session" /\ who[2] = draft[d].member /\ phase[who[2]] # "gone"

\* The route a Send uses: the draft's route id (Bug noRouteIdCheck: the live
\* route of the draft's chat).
SendRoute(d) ==
  IF Bug("noRouteIdCheck")
    THEN IF \E r \in Routes : route[r].ex /\ route[r].chat = draft[d].chat
           THEN CHOOSE r \in Routes : route[r].ex /\ route[r].chat = draft[d].chat
           ELSE draft[d].route
    ELSE draft[d].route

\* answer()'s re-check, as a pure function of the route record `rt` the
\* draft's route id finds now, the draft's agent and channel, whether that
\* agent lives, and the route's live check. On Discord the dead mark is read
\* by the place check (placeOf calls forPlace, which skips dead routes).
Replies(rt) == rt.mode \in AskModes \cup DirectModes
SendOk(rt, dAgent, dChan, isAlive, prob) ==
  /\ rt.ex
  /\ rt.agent = dAgent
  /\ prob = None
  /\ isAlive
  /\ Replies(rt)
  /\ ~rt.dead
  /\ App \in {"dc", "tg"} => dChan \in rt.covers

Recheck(d, r) ==
  SendOk(route[r], draft[d].agent, draft[d].chan, alive[draft[d].agent],
         IF route[r].ex THEN Problem(r) ELSE None)

\* SEND_AFTER: the re-check gives the server's answer after each change. The
\* draft was made on R1 by a1 for channel c1.
AfterChange(ch) ==
  CASE ch = "none" -> <<R1, TRUE, None>>
    [] ch \in {"removed", "readded"} -> <<[R1 EXCEPT !.ex = FALSE], TRUE, None>>
    [] ch = "moved" -> <<[R1 EXCEPT !.agent = "a2"], TRUE, None>>
    [] ch = "movedBack" -> <<R1, TRUE, None>>
    [] ch = "agentKilled" -> <<R1, FALSE, "agent_gone">>
    [] ch = "agentRevived" -> <<[R1 EXCEPT !.dead = TRUE], TRUE, None>>
    [] ch = "agentRevivedChecked" -> <<[R1 EXCEPT !.dead = TRUE], TRUE, None>>
    [] ch = "transferred" -> <<R1, TRUE, "agent_not_yours">>
    [] ch = "chatStop" -> <<R1, TRUE, "agent_chat_only">>
    [] ch = "sendStepOff" ->
         <<[R1 EXCEPT !.mode = CHOOSE md \in DirectModes : TRUE], TRUE, None>>
    [] ch = "prefixSet" -> <<[R1 EXCEPT !.prefix = "p1"], TRUE, None>>
    [] ch = "readOnly" -> <<[R1 EXCEPT !.mode = "read"], TRUE, None>>
    [] ch = "channelShadowed" -> <<[R1 EXCEPT !.covers = @ \ {"c1"}], TRUE, None>>

ASSUME \A row \in SEND_AFTER :
  row[1] = App =>
    LET x == AfterChange(row[2])
    IN SendOk(x[1], "a1", "c1", x[2], x[3]) <=> row[3] = "send"

\* The member's Send passed every check: the tags its send earns. `who`
\* pressed it, the card showed `seen`, route r is the one it goes out on.
\* Replies(rt) is shared with the guard SendOk; the ASSUME on SEND_AFTER
\* binds that guard to the code, so the shared term is the code's own.
StartBad(d, r, who, kind) ==
  (IF MembersOwnTap(who, d) /\ kind = "send" THEN {} ELSE {"noPress"})
  \cup (IF draft[d].seen = draft[d].text THEN {} ELSE {"wrongText"})
  \cup (IF RouteOk(draft[d].route, draft[d].chan)
           /\ route[draft[d].route].agent = draft[d].agent
           /\ Replies(route[draft[d].route])
          THEN {} ELSE {"startDead"})
  \cup (IF route[r].prefixWriter = "member" THEN {} ELSE {"delegated"})
  \cup (IF draft[d].chan \in route[r].covers /\ route[r].chat = draft[d].chat
          THEN {} ELSE {"wrongChat"})

\* What one send try does: the message goes out unless a remembered copy
\* answers for it (the bridge's map, Discord's nonce). Telegram remembers
\* none: its dedup stays empty.
Went(d) == IF d \in dedup THEN 0 ELSE 1

\* The draft after a send try ends, from drafts dr: k flights fewer; a
\* withdrawn draft stays withdrawn, else it takes `st`.
Done(dr, d, st, k) ==
  [dr EXCEPT ![d].fly = @ - k, ![d].tries = @ + (1 - k),
             ![d].st = IF @ = "withdrawn" THEN @ ELSE st]

\* Right before the reply leaves (beforeSend, 9bc398c2), the asks handler
\* marks the draft may-have-gone-out, unless it is marked already; `mine`
\* records that this Send set the mark. Bug noEarlyMark: the mark comes only
\* with a 504 (6f8bf5b4, before 9bc398c2).
Marked(d) ==
  IF Bug("noEarlyMark") THEN [draft EXCEPT ![d].mine = FALSE]
  ELSE [draft EXCEPT ![d].maybe = TRUE, ![d].mine = ~draft[d].maybe]

\* A send that goes out for a draft the agent withdrew.
WithdrawnBad(d) ==
  IF draft[d].st = "withdrawn" /\ Went(d) = 1 THEN {"withdrawnSent"} ELSE {}

\* One outcome of a send try: ok; failed (nothing went out); or no answer in
\* time, sent or not. The agent reads "Sent" only on ok, and only when the
\* deliver to it succeeds: for a killed agent it fails, and for a live one it
\* can be refused (a usage cap, a full queue) or the answering mark cannot be
\* written first (sendAnswer, c10bb56b3). Then the ask stays open
\* (answerDraft returns before close), still marked. k is 1 for a flight
\* (limit inFlight). dr is the drafts with the early mark on.
\* Only a known failure clears the mark, and only one this Send set. Bug
\* clearNotMine: it clears a mark an earlier Send set too.
\* No answer in time (504 messaging_send_unknown) marks the draft again
\* (6f8bf5b4).
Cleared(dr, d, k) ==
  IF dr[d].mine \/ Bug("clearNotMine")
    THEN [Done(dr, d, "open", k) EXCEPT ![d].maybe = FALSE, ![d].mine = FALSE]
    ELSE Done(dr, d, "open", k)
Unsure(dr, d, k) == [Done(dr, d, "open", k) EXCEPT ![d].maybe = TRUE]

\* What the agent reads when its draft closes with nothing sent: "Not sent",
\* or "May have gone out" after the mark.
NotSent(d) == IF draft[d].maybe THEN "maybe" ELSE "notsent"

\* The office knows that d's reply went out (sent-ids.ts): from the sent ring
\* on disk, or from its memory after a failed write.
RingHas(d) == <<d, "disk">> \in ring \/ <<d, "memory">> \in ring
OnlyInMemory(d) == <<d, "memory">> \in ring /\ <<d, "disk">> \notin ring

\* What the agent reads when Don't send, a dismiss, a Postpone or a Rewrite
\* closes the draft: "Went out" when ask:<id> is in the sent ring (8f46c893),
\* else as NotSent. Bug wentWithoutRing: "Went out" on the mark alone.
NoSendTold(d) ==
  IF RingHas(d) \/ (Bug("wentWithoutRing") /\ draft[d].maybe) THEN "went"
  ELSE NotSent(d)

\* Telegram: nothing remembers a send, so a try whose outcome is not known
\* excuses its draft from SendOnce (limit noDedup).
Remembered(dd, d) == IF App = "tg" THEN dd ELSE dd \cup {d}

\* The write of the sent ring after an ok send can fail (family disk; task
\* e7402e43). The office then remembers the key in memory, and the send is
\* still ok. Bug failedWriteThrows (before that task): the failed write is an
\* error, so nothing is remembered and the agent is not told. Bug
\* unsavedForgotten: the send is ok, but nothing is remembered.
Saves == IF Fam("disk") THEN BOOLEAN ELSE {TRUE}
RingAfter(d, saved) ==
  IF saved THEN ring \cup {<<d, "disk">>}
  ELSE IF Bug("failedWriteThrows") \/ Bug("unsavedForgotten") THEN ring
  ELSE ring \cup {<<d, "memory">>}

SendOutcome(d, k, extraBad, dr) ==
  \E o \in {"ok", "failed", "unknownOut", "unknownNot"} :
    /\ excused' = IF App = "tg" /\ o \in {"unknownOut", "unknownNot"}
                   THEN excused \cup {d} ELSE excused
    /\ CASE o = "ok" ->
           /\ out' = [out EXCEPT ![d] = out[d] + Went(d)]
           /\ dedup' = Remembered(dedup, d)
           /\ unsure' = unsure \ {d}
           /\ bad' = bad \cup extraBad \cup WithdrawnBad(d)
           /\ wit' = wit \cup {"sent"}
           /\ \E saved \in Saves, delivered \in BOOLEAN :
                /\ ring' = RingAfter(d, saved)
                /\ IF alive[draft[d].agent] /\ delivered
                      /\ (saved \/ ~Bug("failedWriteThrows"))
                  THEN /\ told' = [told EXCEPT ![d] = "sent"]
                       /\ draft' = Done(dr, d, "closed", k)
                  ELSE /\ draft' = Done(dr, d, "open", k)
                       /\ UNCHANGED told
      [] o = "failed" ->
           \* A known failure: nothing goes out on this try. It can come with a
           \* remembered copy (d \in dedup) too: supervisor.send answers
           \* not_linked (502) while the WhatsApp bridge is down, and a Discord
           \* retry POST can fail on the network or a 5xx while the first post
           \* is out. The restart excuse (dedup \cap unsure) stays.
           /\ draft' = Cleared(dr, d, k)
           /\ unsure' = IF d \in dedup THEN unsure ELSE unsure \ {d}
           /\ bad' = bad \cup extraBad
           /\ UNCHANGED <<out, ring, dedup, told, wit>>
      [] o = "unknownOut" ->
           /\ out' = [out EXCEPT ![d] = out[d] + Went(d)]
           /\ dedup' = Remembered(dedup, d)
           /\ unsure' = unsure \cup {d}
           /\ bad' = bad \cup extraBad \cup WithdrawnBad(d)
           /\ wit' = wit \cup {"unknown"}
           /\ draft' = Unsure(dr, d, k)
           /\ UNCHANGED <<ring, told>>
      [] o = "unknownNot" ->
           /\ d \notin dedup
           /\ unsure' = unsure \cup {d}
           /\ bad' = bad \cup extraBad
           /\ draft' = Unsure(dr, d, k)
           /\ UNCHANGED <<out, ring, dedup, told, wit>>

Answer(d, who, kind) ==
  /\ Fam("drafts")
  /\ draft[d].st = "open"
  /\ draft[d].seen # None                 \* answered from the card
  /\ draft[d].fly = 0 \/ Bug("noDeliveringLock")
  /\ Answerer(who, d) \/ Bug("anyAnswerer")
  /\ LET isSend == kind \in SEND_ANSWERS \/ (kind = "postpone" /\ Bug("tagAfterSend"))
         r == SendRoute(d)
         whoBad == IF MembersOwnTap(who, d) THEN {} ELSE {"answeredByOther"}
     IN
     \* A refused deliver of the agent's text leaves the ask open with nothing
     \* told. For a no-send answer and the ring-again answer that changes
     \* nothing, so the model leaves it out; for a refused Send the check has
     \* marked the route already.
     IF ~isSend THEN
       \* Don't send, a dismiss, a Postpone, a Rewrite (taggedDraftAnswer
       \* comes before the Send test, and before the sent ring): nothing goes
       \* out. After a send that went out the draft is marked (9bc398c2), and
       \* with ask:<id> in the sent ring the agent reads "Went out" (8f46c893).
       /\ alive[draft[d].agent]
       /\ told' = [told EXCEPT ![d] = NoSendTold(d)]
       /\ draft' = [draft EXCEPT ![d].st = "closed",
                                 ![d].early = (draft[d].tries = 0)]
       /\ bad' = bad \cup whoBad
       /\ wit' = wit \cup (IF kind = "postpone" THEN {"postpone"}
                           ELSE IF kind = "rewrite" THEN {"rewrite"} ELSE {})
       /\ UNCHANGED <<ring, dedup, unsure, excused, out, route>>
     ELSE IF RingHas(d) /\ ~Bug("noRingKey") THEN
       \* It went out before: say so again, send nothing.
       /\ alive[draft[d].agent]
       /\ told' = [told EXCEPT ![d] = "sent"]
       /\ draft' = [draft EXCEPT ![d].st = "closed"]
       /\ bad' = bad \cup whoBad
       /\ wit' = wit \cup {"ringAgain"}
       /\ UNCHANGED <<ring, dedup, unsure, excused, out, route>>
     ELSE IF ~(Recheck(d, r) \/ Bug("noSendRecheck")) THEN
       \* The route as it is now refuses: "Not sent", nothing goes out.
       /\ alive[draft[d].agent]
       /\ route' = [route EXCEPT ![r].dead =
            (route[r].dead \/ (route[r].ex /\ Problem(r) # None))]
       /\ bad' = bad \cup whoBad
       /\ \E delivered \in BOOLEAN :
            IF delivered
              THEN /\ told' = [told EXCEPT ![d] = NotSent(d)]
                   /\ draft' = [draft EXCEPT ![d].st = "closed"]
                   /\ wit' = wit \cup {"refused"}
              ELSE UNCHANGED <<told, draft, wit>>
       /\ UNCHANGED <<ring, dedup, unsure, excused, out>>
     ELSE
       /\ draft[d].tries < MaxTries          \* the bound on send tries
       /\ UNCHANGED route
       /\ IF Limit("inFlight")
            THEN /\ draft' = [Marked(d) EXCEPT ![d].fly = @ + 1, ![d].tries = @ + 1]
                 /\ unsure' = unsure \cup {d}
                 /\ bad' = bad \cup whoBad \cup StartBad(d, r, who, kind)
                 /\ UNCHANGED <<ring, dedup, excused, out, told, wit>>
            ELSE SendOutcome(d, 0, whoBad \cup StartBad(d, r, who, kind),
                             Marked(d))
  /\ UNCHANGED <<phase, manager, alive, access, unfit, pending, missed, gate,
                 stepAsk, nOut, nReplies, steps>>

\* Limit inFlight: the send command is on its way while the office changes.
\* It goes out as written (the WhatsApp bridge read its allowlist before the
\* change arrived; Discord does not check again).
Wire(d) ==
  /\ Fam("drafts") /\ Limit("inFlight")
  /\ draft[d].fly > 0
  /\ SendOutcome(d, 1,
       IF RouteOk(draft[d].route, draft[d].chan) THEN {} ELSE {"wireDead"},
       draft)
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending, missed,
                 gate, stepAsk, nOut, nReplies, steps>>

\* The agent withdraws its draft (DELETE /api/agents/:id/asks/:askId). It
\* waits for the delivering lock (ea5276640): 409 while an answer is on its
\* way. Bug noDeliveringLock takes the lock away here too.
Withdraw(d) ==
  /\ Fam("drafts")
  /\ draft[d].st = "open"
  /\ draft[d].fly = 0 \/ Bug("noDeliveringLock")
  /\ draft' = [draft EXCEPT ![d].st = "withdrawn",
                            ![d].early = (draft[d].tries = 0)]
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending, missed,
                 gate, ring, dedup, unsure, excused, out, told, stepAsk, bad,
                 wit, nOut, nReplies, steps>>

\* Limit restart: the office restarts with sends on their way. Each may have
\* gone out. The WhatsApp bridge restarts with it and forgets its sends;
\* Discord keeps its nonces; Telegram remembers no send. The sent ring is on
\* disk, but a key that was only in memory is lost. The early mark is on disk
\* too, so a cut send or a lost key leaves its draft marked. A lost key is
\* excused here, not at its failed write: until the restart the office must
\* know it. On Discord the nonce still answers for it (unsure: NonceExpire).
Flying == {d \in Drafts : draft[d].fly > 0}
Lost == {d \in Drafts : OnlyInMemory(d)}

Restart ==
  /\ Fam("drafts") /\ Limit("restart")
  /\ \E S \in SUBSET Flying :
       /\ out' = [d \in Drafts |-> IF d \in S /\ d \notin dedup
                                     THEN out[d] + 1 ELSE out[d]]
       /\ dedup' = CASE App = "wa" -> {}
                     [] App = "dc" -> dedup \cup S
                     [] App = "tg" -> dedup
       /\ excused' = excused \cup (IF App \in {"wa", "tg"}
                                     THEN (dedup \cap unsure) \cup Flying \cup Lost
                                     ELSE Lost \ dedup')
       /\ unsure' = unsure \cup Flying \cup Lost
       /\ draft' = [d \in Drafts |-> [draft[d] EXCEPT !.fly = 0]]
  /\ ring' = {x \in ring : x[2] = "disk"}
  /\ wit' = wit \cup {"restart"}
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending, missed,
                 gate, told, stepAsk, bad, nOut, nReplies, steps>>

\* Limit restart (WhatsApp): the bridge child alone restarts.
BridgeRestart ==
  /\ Fam("drafts") /\ Limit("restart") /\ App = "wa"
  /\ dedup # {}
  /\ Flying = {}
  /\ dedup' = {}
  /\ excused' = excused \cup (dedup \cap unsure)
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending, missed,
                 gate, draft, ring, unsure, out, told, stepAsk, bad, wit,
                 nOut, nReplies, steps>>

\* Limit nonceWindow (Discord): Discord forgets a nonce after a few minutes.
NonceExpire(d) ==
  /\ Fam("drafts") /\ Limit("nonceWindow") /\ App = "dc"
  /\ d \in dedup
  /\ draft[d].fly = 0
  /\ dedup' = dedup \ {d}
  /\ excused' = excused \cup ({d} \cap unsure)
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending, missed,
                 gate, draft, ring, unsure, out, told, stepAsk, bad, wit,
                 nOut, nReplies, steps>>

\* ---------------------------------------------------------------------------
\* Office changes. Without the limit inFlight they wait for no send on its
\* way (the send and its answer are one step).

NoSendInFlight == Limit("inFlight") \/ Flying = {}

Change ==
  /\ steps < MaxSteps
  /\ steps' = steps + 1
  /\ NoSendInFlight

\* After a change of agents, a route whose agent no longer fits is marked in
\* the ghost `unfit`, the truth behind "silentRevive".
UnfitAfter(mgr, alv, acc) ==
  [r \in Routes |-> unfit[r] \/
     (route[r].ex /\
       (~alv[route[r].agent]
        \/ (mgr[route[r].agent] # route[r].member /\ ~IsOwner(route[r].member))
        \/ acc[route[r].agent] = "chat"))]

\* The agent manager fires onAgentFitChanged on a kill and on a change of
\* manager or access, and the office runs checkAgent: check() on every
\* member's routes to that agent, which marks the unfit ones dead at once,
\* with the same function as check() (ProblemIn).
\* Bug lazyMark: the mark waits for the next check (before d6e8b37e).
EagerDead(mgr, alv, acc) ==
  IF Bug("lazyMark") THEN route
  ELSE [r \in Routes |->
          [route[r] EXCEPT !.dead =
             @ \/ (route[r].ex /\ ProblemIn(r, mgr, alv, acc) # None)]]

\* A route update by principal p (PATCH): a new agent must fit; the update
\* clears the dead mark. A change by a delegate is marked on the route.
Update(p, r, field, v) ==
  /\ Fam("admin") /\ Change
  /\ MayDo(p, "update")
  /\ route[r].ex /\ phase[route[r].member] = "live"
  /\ LET next == CASE field = "agent" -> [route[r] EXCEPT !.agent = v]
                   [] field = "mode" -> [route[r] EXCEPT !.mode = v]
                   [] field = "prefix" -> [route[r] EXCEPT !.prefix = v]
         nextAgent == next.agent
     IN /\ next # route[r]
        /\ ~Unfit(route[r].member, nextAgent)
        /\ route' = [route EXCEPT ![r] =
             [next EXCEPT !.dead = FALSE,
                          !.modeWriter = IF field = "mode"
                                           THEN IF Delegate(p) THEN "delegate"
                                                ELSE "member"
                                           ELSE @,
                          !.prefixWriter = IF field = "prefix"
                                             THEN IF Delegate(p) THEN "delegate"
                                                  ELSE "member"
                                             ELSE @]]
  /\ unfit' = [unfit EXCEPT ![r] = FALSE]
  /\ bad' = bad \cup (IF ActsForMember(p) THEN {} ELSE {"modeByOther"})
  /\ UNCHANGED <<phase, manager, alive, access, pending, missed, gate, draft,
                 ring, dedup, unsure, excused, out, told, stepAsk, wit, nOut,
                 nReplies>>

\* A messaging-route step ask: any agent proposes a change, and only the
\* route's member applies it, as the member.
StepPropose(r, field, v) ==
  /\ Fam("admin") /\ Change
  /\ stepAsk = NoStep /\ route[r].ex
  /\ stepAsk' = [rt |-> r, field |-> field, v |-> v]
  /\ UNCHANGED <<phase, manager, alive, access, route, unfit, pending, missed,
                 gate, draft, ring, dedup, unsure, excused, out, told, bad,
                 wit, nOut, nReplies>>

StepApply(who) ==
  /\ Fam("admin") /\ NoSendInFlight
  /\ stepAsk # NoStep
  /\ LET r == stepAsk.rt
         next == CASE stepAsk.field = "agent" -> [route[r] EXCEPT !.agent = stepAsk.v]
                   [] stepAsk.field = "mode" -> [route[r] EXCEPT !.mode = stepAsk.v]
                   [] stepAsk.field = "prefix" -> [route[r] EXCEPT !.prefix = stepAsk.v]
     IN /\ route[r].ex /\ phase[route[r].member] = "live"
        /\ who = <<"session", route[r].member>> \/ Bug("stepAnyone")
        /\ ~Unfit(route[r].member, next.agent)
        /\ route' = [route EXCEPT ![r] =
             [next EXCEPT !.dead = FALSE,
                          !.modeWriter = IF stepAsk.field = "mode" THEN "member" ELSE @,
                          !.prefixWriter = IF stepAsk.field = "prefix" THEN "member" ELSE @]]
        /\ unfit' = [unfit EXCEPT ![r] = FALSE]
        /\ bad' = bad \cup (IF who[1] = "session" /\ who[2] = route[r].member
                              THEN {} ELSE {"modeByOther"})
  /\ stepAsk' = NoStep
  /\ wit' = wit \cup {"step"}
  /\ UNCHANGED <<phase, manager, alive, access, pending, missed, gate, draft,
                 ring, dedup, unsure, excused, out, told, nOut, nReplies, steps>>

\* The member removes a route; a later add of the same chat takes slot r2.
Remove(p, r) ==
  /\ Fam("admin") /\ Change
  /\ MayDo(p, "remove")
  /\ route[r].ex /\ phase[route[r].member] = "live"
  /\ route' = [route EXCEPT ![r].ex = FALSE]
  /\ wit' = wit \cup {"removed"}
  /\ bad' = bad \cup (IF ActsForMember(p) THEN {} ELSE {"modeByOther"})
  /\ UNCHANGED <<phase, manager, alive, access, unfit, pending, missed, gate,
                 draft, ring, dedup, unsure, excused, out, told, stepAsk,
                 nOut, nReplies>>

ReAdd ==
  /\ Fam("admin") /\ Change
  /\ ~route["r1"].ex /\ ~route["r2"].ex /\ phase["m"] = "live"
  /\ ~Unfit("m", "a1")
  /\ route' = [route EXCEPT !["r2"] = [R1 EXCEPT !.covers = route["r1"].covers]]
  /\ unfit' = [unfit EXCEPT !["r2"] = FALSE]
  /\ UNCHANGED <<phase, manager, alive, access, pending, missed, gate, draft,
                 ring, dedup, unsure, excused, out, told, stepAsk, bad, wit,
                 nOut, nReplies>>

\* Discord: a channel stops going to the route (moved, or a more specific
\* route takes it).
Uncover(c) ==
  /\ Fam("admin") /\ Change /\ App = "dc"
  /\ c \in route["r1"].covers
  /\ route' = [route EXCEPT !["r1"].covers = @ \ {c}]
  /\ UNCHANGED <<phase, manager, alive, access, unfit, pending, missed, gate,
                 draft, ring, dedup, unsure, excused, out, told, stepAsk, bad,
                 wit, nOut, nReplies>>

Kill(a) ==
  /\ Fam("agents") /\ Change
  /\ alive[a]
  /\ alive' = [alive EXCEPT ![a] = FALSE]
  /\ unfit' = UnfitAfter(manager, alive', access)
  /\ route' = EagerDead(manager, alive', access)
  /\ UNCHANGED <<phase, manager, access, pending, missed, gate, draft,
                 ring, dedup, unsure, excused, out, told, stepAsk, bad, wit,
                 nOut, nReplies>>

\* A revive keeps the agent's id and manager.
Revive(a) ==
  /\ Fam("agents") /\ Change
  /\ ~alive[a]
  /\ alive' = [alive EXCEPT ![a] = TRUE]
  /\ wit' = wit \cup {"revive"}
  /\ UNCHANGED <<phase, manager, access, route, unfit, pending, missed, gate,
                 draft, ring, dedup, unsure, excused, out, told, stepAsk, bad,
                 nOut, nReplies>>

\* An office owner gives the agent another manager.
Transfer(a, x) ==
  /\ Fam("agents") /\ Change
  /\ manager[a] # x /\ phase[x] = "live"
  /\ manager' = [manager EXCEPT ![a] = x]
  /\ unfit' = UnfitAfter(manager', alive, access)
  /\ route' = EagerDead(manager', alive, access)
  /\ UNCHANGED <<phase, alive, access, pending, missed, gate, draft,
                 ring, dedup, unsure, excused, out, told, stepAsk, bad, wit,
                 nOut, nReplies>>

SetAccess(a, v) ==
  /\ Fam("agents") /\ Change
  /\ access[a] # v
  /\ access' = [access EXCEPT ![a] = v]
  /\ unfit' = UnfitAfter(manager, alive, access')
  /\ route' = EagerDead(manager, alive, access')
  /\ UNCHANGED <<phase, manager, alive, pending, missed, gate, draft,
                 ring, dedup, unsure, excused, out, told, stepAsk, bad, wit,
                 nOut, nReplies>>

\* Member removal, as office-users-routes runs it: m's agents (live and
\* killed) go to the heir; then the messaging state goes (routes, bursts,
\* the bridge and the bots); then the record. A restore brings the record
\* and the agents the heir still has back, not the routes.
PassAgents ==
  /\ Fam("members") /\ Change
  /\ phase["m"] = "live"
  /\ phase' = [phase EXCEPT !["m"] = "passed"]
  /\ manager' = [a \in Agents |-> IF manager[a] = "m" THEN Heir ELSE manager[a]]
  /\ unfit' = UnfitAfter(manager', alive, access)
  /\ route' = EagerDead(manager', alive, access)
  /\ UNCHANGED <<alive, access, pending, missed, gate, draft, ring,
                 dedup, unsure, excused, out, told, stepAsk, bad, wit, nOut,
                 nReplies>>

MessagingGone ==
  /\ Fam("members") /\ Change
  /\ phase["m"] = "passed"
  /\ phase' = [phase EXCEPT !["m"] = "msgGone"]
  /\ route' = IF Bug("keepRoutes") THEN route
              ELSE [r \in Routes |-> IF route[r].member = "m"
                                       THEN [route[r] EXCEPT !.ex = FALSE]
                                       ELSE route[r]]
  \* On Telegram an update in flight survives disconnect(), but its second
  \* look (mayHandOver) drops it: the same as this reset.
  /\ pending' = IF Bug("keepRoutes") THEN pending ELSE [c \in Chats |-> NoMsg]
  /\ UNCHANGED <<manager, alive, access, unfit, missed, gate, draft, ring,
                 dedup, unsure, excused, out, told, stepAsk, bad, wit, nOut,
                 nReplies>>

DeleteRecord ==
  /\ Fam("members") /\ Change
  /\ phase["m"] = "msgGone"
  /\ phase' = [phase EXCEPT !["m"] = "gone"]
  /\ UNCHANGED <<manager, alive, access, route, unfit, pending, missed, gate,
                 draft, ring, dedup, unsure, excused, out, told, stepAsk, bad,
                 wit, nOut, nReplies>>

Restore ==
  /\ Fam("members") /\ Change
  /\ phase["m"] = "gone"
  /\ phase' = [phase EXCEPT !["m"] = "live"]
  /\ manager' = [a \in Agents |-> IF a = "a1" /\ manager[a] = Heir THEN "m"
                                  ELSE manager[a]]
  /\ wit' = wit \cup {"restored"}
  /\ UNCHANGED <<alive, access, route, unfit, pending, missed, gate, draft,
                 ring, dedup, unsure, excused, out, told, stepAsk, bad, nOut,
                 nReplies>>

\* ---------------------------------------------------------------------------

Next ==
  \/ \E c \in Chats : Outside(c) \/ Flush(c) \/ Uncover(c)
  \/ Disconnect \/ OfficeStop \/ Ready \/ ServerList
  \/ \E c \in Chats : CatchUp(c) \/ OldReadEnds(c) \/ FlushRefused(c)
  \/ \E a \in Agents, r \in Routes, t \in Texts, ch \in Chats : Reply(a, r, t, ch)
  \/ \E d \in Drafts : Render(d) \/ Withdraw(d) \/ Wire(d) \/ NonceExpire(d)
  \/ \E d \in Drafts, t \in Texts : EditDraft(d, t)
  \/ \E d \in Drafts, who \in Answerers, k \in AnswerTypes : Answer(d, who, k)
  \/ Restart \/ BridgeRestart
  \/ \E p \in AllPrincipals, r \in Routes :
       \/ \E a \in Agents : Update(p, r, "agent", a)
       \/ \E md \in Modes : Update(p, r, "mode", md)
       \/ \E px \in Prefixes : Update(p, r, "prefix", px)
  \/ \E r \in Routes :
       \/ \E p \in AllPrincipals : Remove(p, r)
       \/ \E md \in Modes : StepPropose(r, "mode", md)
       \/ \E px \in Prefixes : StepPropose(r, "prefix", px)
  \/ \E who \in Answerers : StepApply(who)
  \/ ReAdd
  \/ \E a \in Agents : Kill(a) \/ Revive(a)
                       \/ (\E x \in Members : Transfer(a, x))
                       \/ (\E v \in {"standard", "chat"} : SetAccess(a, v))
  \/ PassAgents \/ MessagingGone \/ DeleteRecord \/ Restore

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties. Each forbidden event leaves its tag in `bad`.

\* An outside message reaches its agent inside the data block, marked as a
\* messaging sender.
OutsideMarked == "unmarked" \notin bad
\* ... and only the agent of the live route that takes its chat now, while
\* the route's member is not being removed.
OnlyRoutedAgent == "wrongAgent" \notin bad
\* A route whose agent stopped fitting (killed, moved to another manager,
\* chat stop) delivers and sends again only after a route update.
NoSilentRevive == "silentRevive" \notin bad
\* A delivery never passes an older message that people posted while the
\* office or the gateway was down: the catch-up read it, or the chat's next
\* delivery notes that messages are missing.
NoSilentSkip == "skipped" \notin bad
\* Only the draft's member, from a session, answers it.
OnlyMemberAnswers == "answeredByOther" \notin bad
\* A draft goes out only after its member's Send ...
SendAfterPress == "noPress" \notin bad
\* ... with the text the card showed (after the route's prefix).
ExactText == "wrongText" \notin bad
\* ... on its own route, live at the Send, to the draft's chat or channel.
SendOnLiveRoute == "startDead" \notin bad
OnlyRoutedChat == "wrongChat" \notin bad
\* ... at most once, except when a restart or Discord's nonce window lost
\* the memory of a send that may have gone out, or a restart lost a key that
\* was only in memory, or, on Telegram, which
\* remembers no send, after a try whose outcome is not known (that draft
\* only).
SendOnce == \A d \in Drafts : out[d] <= 1 \/ d \in excused
SendOnceStrict == \A d \in Drafts : out[d] <= 1
\* A draft closed (Don't send, other words, a dismiss, a Postpone, a Rewrite,
\* a withdrawal) before any Send of it started never goes out.
ClosedSendsNothing == \A d \in Drafts : draft[d].early => out[d] = 0
\* No send goes out after the agent withdrew the draft.
WithdrawnSendsNothing == "withdrawnSent" \notin bad
\* A send that was on its way when the route changed (limit inFlight).
NoWireAfterChange == "wireDead" \notin bad
\* A reply goes out at once only on a route whose Send step is off.
DirectOnlyWhenOff == "directOnAsk" \notin bad
\* The Send step and the prefix are set only by the member (limit delegate:
\* on Discord, their privileged agent or its app too).
OnlyMemberChanges == "modeByOther" \notin bad
NoDelegatedSend == "delegated" \notin bad
\* The agent reads "Not sent" only when nothing went out.
AgentToldTruth ==
  \A d \in Drafts : told[d] = "notsent" => out[d] = 0
\* The agent reads "Went out" only when the reply went out.
WentToldTruth ==
  \A d \in Drafts : told[d] = "went" => out[d] >= 1

TypeOK ==
  /\ phase \in [Members -> {"live", "passed", "msgGone", "gone"}]
  /\ manager \in [Agents -> Members]
  /\ alive \in [Agents -> BOOLEAN]
  /\ missed \in [Chats -> {"none", "posted", "under", "noted"}]
  /\ gate \in [st : {"down", "ready", "up"}, held : SUBSET Chats,
              old : SUBSET Chats]
  /\ ring \subseteq (Drafts \X {"disk", "memory"}) /\ dedup \subseteq Drafts
  /\ out \in [Drafts -> 0..3]

\* Witnesses: a step that must be reachable. Each is violated when it fires.
W_Flush == "flush" \notin wit
W_Sent == "sent" \notin wit
W_Direct == "direct" \notin wit
W_Postpone == "postpone" \notin wit
W_Rewrite == "rewrite" \notin wit
W_Refused == "refused" \notin wit
W_RingAgain == "ringAgain" \notin wit
W_CatchUp == "catchup" \notin wit
W_HeldLive == "heldLive" \notin wit
W_Noted == "noted" \notin wit
W_StopHeld == "stopHeld" \notin wit
W_ReadyAgain == "readyAgain" \notin wit
W_Restored == "restored" \notin wit
W_StaysDead == "staysDead" \notin wit
\* The dead mark is set at the change itself, before any message, reply or
\* Send could run a check.
W_MarkedAtChange == ~\E r \in Routes :
  route[r].ex /\ route[r].dead /\ nOut = 0 /\ nReplies = 0
W_Step == "step" \notin wit
W_Unknown == "unknown" \notin wit
W_Maybe == ~\E d \in Drafts : told[d] = "maybe"
W_Went == ~\E d \in Drafts : told[d] = "went"
\* A Send went out to a live agent whose deliver was refused: no office
\* change has run, so no kill.
W_DeliverRefused == ~\E d \in Drafts :
  draft[d].st = "open" /\ RingHas(d) /\ steps = 0
\* A key that only the office's memory has, and a second Send answered from it.
W_OnlyInMemory == ~\E d \in Drafts : OnlyInMemory(d)
W_MemoryAgain == ~\E d \in Drafts :
  OnlyInMemory(d) /\ "ringAgain" \in wit /\ out[d] = 1
W_Restart == "restart" \notin wit
\* A refusal of each kind, from the state at the Send.
W_RefusedRemoved == ~\E d \in Drafts :
  told[d] = "notsent" /\ ~draft[d].early /\ ~route[draft[d].route].ex
W_RefusedMoved == ~\E d \in Drafts :
  told[d] = "notsent" /\ ~draft[d].early /\ route[draft[d].route].ex
  /\ route[draft[d].route].agent # draft[d].agent
W_RefusedRead == ~\E d \in Drafts :
  told[d] = "notsent" /\ ~draft[d].early /\ ~Replies(route[draft[d].route])
W_RefusedUncovered == ~\E d \in Drafts :
  told[d] = "notsent" /\ ~draft[d].early
  /\ draft[d].chan \notin route[draft[d].route].covers
=============================================================================
