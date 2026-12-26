-------------------------------- MODULE Asks --------------------------------
(***************************************************************************)
(* Asks and their answers: who answers, once, against the text they saw,  *)
(* and where a secret value or a sudo password goes. See                   *)
(* formal/asks/README.md.                                                  *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, Sequences

\* BEGIN CONFORMANCE
\* Which callers the route guards admit to each answer route (the executor's
\* stages before the handler; the handler's own checks are MAY_ANSWER).
\* Callers: "member" (a browser session of a member who is not an office
\* owner), "owner" (a browser session of an office owner), "token" (an API
\* token of a member, every area), "ownerToken" (one of an office owner),
\* "agentStandard", "agentPrivileged" (an agent of that member at Standard,
\* and privileged), "ownerAgentPrivileged" (a privileged agent of an office
\* owner), "app", "cronRun". No agent, app or schedule run calls any of
\* them, and only an office owner's browser session runs a sudo request.
\* Only a member's browser session answers a computer prompt card, and no
\* API token.
ROUTE_CALLERS == {
  <<"asks.reply", "member">>, <<"asks.reply", "owner">>,
  <<"asks.reply", "token">>, <<"asks.reply", "ownerToken">>,
  <<"asks.dismiss", "member">>, <<"asks.dismiss", "owner">>,
  <<"asks.dismiss", "token">>, <<"asks.dismiss", "ownerToken">>,
  <<"asks.postpone", "member">>, <<"asks.postpone", "owner">>,
  <<"asks.postpone", "token">>, <<"asks.postpone", "ownerToken">>,
  <<"asks.rewrite", "member">>, <<"asks.rewrite", "owner">>,
  <<"asks.rewrite", "token">>, <<"asks.rewrite", "ownerToken">>,
  <<"asks.simplify", "member">>, <<"asks.simplify", "owner">>,
  <<"asks.simplify", "token">>, <<"asks.simplify", "ownerToken">>,
  <<"secretRequests.save", "member">>, <<"secretRequests.save", "owner">>,
  <<"secretRequests.save", "token">>,
  <<"secretRequests.save", "ownerToken">>,
  <<"secretRequests.decline", "member">>,
  <<"secretRequests.decline", "owner">>,
  <<"secretRequests.decline", "token">>,
  <<"secretRequests.decline", "ownerToken">>,
  <<"sudoRequests.run", "owner">>,
  <<"sudoRequests.decline", "owner">>,
  <<"asks.computerAnswer", "member">>, <<"asks.computerAnswer", "owner">>
}
\* Who may answer an open ask, as the handlers decide it (readableBy for a
\* plain ask: askVisibleTo or askShownToOwnerAsOther over askAudienceFor; a
\* secret request: askVisibleTo; a sudo request: askVisibleTo and an office
\* owner). A row <<kind, role, via, reach, view>> may answer; every other
\* combination may not.
\*   kind: "member" (a plain ask that names members), "room" (a room ask),
\*     "secretPersonal" (a personal secret request; the member it names is
\*     the agent's manager and the secret's owner), "secretOffice" (an office
\*     secret request that names no owner), "secretOfficeNamed" (one that
\*     names an owner), "secretPersonalOther" (a personal request that
\*     names a member who is not the manager; the value goes to the
\*     manager's secrets, and the manager who opened it still manages the
\*     agent), "secretPersonalOtherMoved" (the same after the agent's
\*     manager changed), "sudo" (a sudo request; it names an owner),
\*     "computer" (a computer prompt card; it names the computer's member,
\*     the agent's manager when it opened, and asks.computerAnswer is its
\*     only answer: every other answer route refuses it).
\*   role: "named" (a member the ask names, not an office owner),
\*     "namedOwner" (an office owner the ask names), "other" (a member it
\*     does not name, not an owner), "owner" (an office owner it does not
\*     name). A room ask names every member who reaches the room: only
\*     "named" and "namedOwner" apply to it.
\*   via: "session" (a browser session, or an API token with no room
\*     limit), "tokenIn" (a room-limited API token whose rooms hold the
\*     agent's room), "tokenOut" (one whose rooms do not).
\*   reach: "reach" or "noReach" (the member can see the agent's room).
\*   view: "shown" or "hidden" (the member hides the room).
MAY_ANSWER == {
  <<"member", "named", "session", "reach", "shown">>,
  <<"member", "named", "session", "reach", "hidden">>,
  <<"member", "named", "tokenIn", "reach", "shown">>,
  <<"member", "named", "tokenIn", "reach", "hidden">>,
  <<"member", "namedOwner", "session", "reach", "shown">>,
  <<"member", "namedOwner", "session", "reach", "hidden">>,
  <<"member", "namedOwner", "tokenIn", "reach", "shown">>,
  <<"member", "namedOwner", "tokenIn", "reach", "hidden">>,
  <<"member", "owner", "session", "reach", "shown">>,
  <<"member", "owner", "session", "reach", "hidden">>,
  <<"room", "named", "session", "reach", "shown">>,
  <<"room", "named", "tokenIn", "reach", "shown">>,
  <<"room", "namedOwner", "session", "reach", "shown">>,
  <<"room", "namedOwner", "tokenIn", "reach", "shown">>,
  <<"secretPersonal", "named", "session", "reach", "shown">>,
  <<"secretPersonal", "named", "session", "reach", "hidden">>,
  <<"secretPersonal", "named", "tokenIn", "reach", "shown">>,
  <<"secretPersonal", "named", "tokenIn", "reach", "hidden">>,
  <<"secretPersonal", "namedOwner", "session", "reach", "shown">>,
  <<"secretPersonal", "namedOwner", "session", "reach", "hidden">>,
  <<"secretPersonal", "namedOwner", "tokenIn", "reach", "shown">>,
  <<"secretPersonal", "namedOwner", "tokenIn", "reach", "hidden">>,
  <<"secretOffice", "owner", "session", "reach", "shown">>,
  <<"secretOffice", "owner", "session", "reach", "hidden">>,
  <<"secretOfficeNamed", "namedOwner", "session", "reach", "shown">>,
  <<"secretOfficeNamed", "namedOwner", "session", "reach", "hidden">>,
  <<"secretPersonalOther", "named", "session", "reach", "shown">>,
  <<"secretPersonalOther", "named", "session", "reach", "hidden">>,
  <<"secretPersonalOther", "named", "tokenIn", "reach", "shown">>,
  <<"secretPersonalOther", "named", "tokenIn", "reach", "hidden">>,
  <<"secretPersonalOther", "namedOwner", "session", "reach", "shown">>,
  <<"secretPersonalOther", "namedOwner", "session", "reach", "hidden">>,
  <<"secretPersonalOther", "namedOwner", "tokenIn", "reach", "shown">>,
  <<"secretPersonalOther", "namedOwner", "tokenIn", "reach", "hidden">>,
  <<"secretPersonalOtherMoved", "namedOwner", "session", "reach", "shown">>,
  <<"secretPersonalOtherMoved", "namedOwner", "session", "reach", "hidden">>,
  <<"sudo", "namedOwner", "session", "reach", "shown">>,
  <<"sudo", "namedOwner", "session", "reach", "hidden">>,
  <<"computer", "named", "session", "reach", "shown">>,
  <<"computer", "named", "session", "reach", "hidden">>,
  <<"computer", "named", "session", "noReach", "shown">>,
  <<"computer", "named", "session", "noReach", "hidden">>,
  <<"computer", "namedOwner", "session", "reach", "shown">>,
  <<"computer", "namedOwner", "session", "reach", "hidden">>,
  <<"computer", "namedOwner", "session", "noReach", "shown">>,
  <<"computer", "namedOwner", "session", "noReach", "hidden">>
}
\* The asks.* answer routes that answer a computer prompt card. Reply,
\* dismiss, postpone, rewrite and simplify refuse a card (409
\* computer_prompt), so no text answer closes one.
CARD_ANSWER_ROUTES == {"asks.computerAnswer"}
\* END CONFORMANCE

MayAnswer(kind, role, via, reach, view) ==
  <<kind, role, via, reach, view>> \in MAY_ANSWER
MayCall(route, caller) == <<route, caller>> \in ROUTE_CALLERS

\* An API token only narrows what a browser session of its member may
\* answer, so the model checks sessions: every token row has its session row.
ASSUME \A r \in MAY_ANSWER :
  r[3] # "session" => <<r[1], r[2], "session", r[4], r[5]>> \in MAY_ANSWER

CONSTANTS
    Bugs,         \* defects put back (README "Mutants")
    Limits,       \* documented limits switched on: "writeFail"
    Families,     \* step families a model runs (README "Models")
    PlainKind,    \* "member" or "room": who the plain ask is for
    Named,        \* the members a "member" ask names
    Hidden,       \* the members who hide the agent's room
    Answerers,    \* the members who act in the browser
    Kinds,        \* the answers a member may give (README "Answers")
    EditTiming,   \* "quiet" or "any" (README "Edit timing")
    DeleteTiming, \* "quiet" or "any"
    MaxEdits,     \* edits of the plain ask
    MaxTaps,      \* answers members start
    SecretNamed   \* "manager" or "other": the member the secret request names

\* The cast. "mgr" manages the agent; "own" is the office owner; "mem" is
\* another member of the agent's room; "out" cannot reach the room.
Members == {"mgr", "mem", "own", "out"}
Agent == "agt"
\* The agents of ROUTE_CALLERS. With bug agentAnswers the table admits them
\* on the answer routes.
AgentCallers == {"agentStandard", "agentPrivileged", "ownerAgentPrivileged"}
\* The value requests: a personal secret request ("s1", and "s2" when a
\* manager move opens it again), a sudo request ("u1") and a computer prompt
\* card ("c1"; the office opens and closes it, the member's answer grants an
\* app on their own computer).
SecretIds == {"s1", "s2"}
SudoIds == {"u1"}
ComputerIds == {"c1"}
ValueIds == SecretIds \cup SudoIds \cup ComputerIds
None == "none"
\* The member a secret request names, and the agent's manager after a move.
SecretMember == IF SecretNamed = "other" THEN "mem" ELSE "mgr"
NewManager == IF SecretNamed = "other" THEN "own" ELSE "mem"
MovedNamed(named) == IF named = "mgr" THEN NewManager ELSE named
NoHeld == [ver |-> -1, kind |-> None, n |-> 0]
NoWait == [ver |-> -1, kind |-> None, n |-> 0, back |-> 0]
\* A value card the browser does not show.
NoCard == <<>>
\* An answer the agent reads as the end of the plain ask's question.
Closing == {"reply", "dismiss", "postpone", "replyAuto"}

VARIABLES
    p,          \* the plain ask in the store: [st, ver, rule, mark, ansVer,
                \* pend: the n of the answer its mark waits on, 0 for none,
                \* last: the n of the last answer the agent has (lastAnswer),
                \* back: how many take-backs reopened or freed it]
    hist,       \* its history record: how it closed, and the entry as it was
    card,       \* the version each member's browser shows, -1 for none
    held,       \* each member's answer between the tap and the post
    delivering, \* the in-memory busy set holds the plain ask
    fly,        \* answers past the check: posted, then accepted
    queue,      \* the agent's queued messages (durable)
    read,       \* the messages the agent has read
    deleted,    \* the agent's delete of the plain ask returned
    reqs,       \* the value requests: [st, target (whose secrets), what (a secret's
                \* hosts, a sudo request's command), named]
    vcard,      \* each member's value cards: the target and what each shows
    store,      \* the secret store: the values saved
    runner,     \* the sudo runs: the passwords that reached them; and the
                \* answers sent to a computer: the card each was tapped on
    vcount,     \* saves, declines and runs per value request
    owners, reach, manager,
    env,        \* the office changes done (each at most once)
    taps, stops, fails,
    wrongAnswerer, lateAnswer, staleQuote, closeNewer, reopenWithdrawn,
    events,     \* branches taken, for the witnesses
    rs          \* the browser's second tries (family "resend"): [wait: each
                \* member's answer with no reply yet, tries, undone: the
                \* answers taken back, twice, falseRefusal, falseSent]

vars == <<rs, p, hist, card, held, delivering, fly, queue, read, deleted, reqs,
          vcard, store, runner, vcount, owners, reach, manager, env, taps,
          stops, fails, wrongAnswerer, lateAnswer, staleQuote, closeNewer,
          reopenWithdrawn, events>>
ghosts == <<wrongAnswerer, lateAnswer, staleQuote, closeNewer,
            reopenWithdrawn, events>>

Bug(b) == b \in Bugs
\* Whether the route guards admit agent caller c (ROUTE_CALLERS). Bug
\* agentAnswers adds every agent caller on every answer route; bug
\* ownerAgentSudo adds an owner's privileged agent on sudoRequests.run.
AgentMayCall(route, c) ==
  \/ MayCall(route, c)
  \/ Bug("agentAnswers")
  \/ Bug("ownerAgentSudo") /\ c = "ownerAgentPrivileged"
     /\ route = "sudoRequests.run"
\* The member whose userId an agent caller's token carries.
AgentMember(c) == IF c = "ownerAgentPrivileged" THEN "own" ELSE manager
On(fam) == fam \in Families
\* An answer is on its way: in memory (the in-flight set), or as the
\* entry's mark on disk (task 3d7c839e), which outlives a stop and a
\* failed write of the close until the boot settles it.
Busy == delivering \/ p.pend # 0

\* ---------------------------------------------------------------------------
\* Who may answer, as the code decides it: MAY_ANSWER read with the live
\* roles, room access and view (askVisibleTo, askShownToOwnerAsOther).
ReachOf(m) == IF m \in reach \/ Bug("noReachCheck") THEN "reach" ELSE "noReach"
ViewOf(m) == IF m \in Hidden THEN "hidden" ELSE "shown"
Owner(m) == m \in owners

PlainRole(m) ==
  IF PlainKind = "room" \/ m \in Named
  THEN (IF Owner(m) THEN "namedOwner" ELSE "named")
  ELSE (IF Owner(m) THEN "owner" ELSE "other")

PlainVisible(m) ==
  \/ MayAnswer(PlainKind, PlainRole(m), "session", ReachOf(m), ViewOf(m))
  \* askShownToOwnerAsOther with its room refusal dropped: an owner who
  \* hides the room answers its room ask.
  \/ /\ Bug("roomOwnerOther") /\ PlainKind = "room" /\ Owner(m)
     /\ ReachOf(m) = "reach"

\* A secret request saves into the secrets of its target, the manager who
\* opened it. It names that manager, or another member who holds the value
\* (task 8956535e), who answers only while the target manages the agent.
ValueKind(id) ==
  IF id \in SudoIds THEN "sudo"
  ELSE IF id \in ComputerIds THEN "computer"
  ELSE IF reqs[id].named = reqs[id].target THEN "secretPersonal"
  ELSE IF manager = reqs[id].target THEN "secretPersonalOther"
  ELSE "secretPersonalOtherMoved"
\* With bug ownersAtOpen, the owner role of a sudo answer is read as it was
\* when the request opened (both the route guard and answerable).
SudoOwner(m) == IF Bug("sudoNoLiveOwner") THEN m = "own" ELSE Owner(m)
ValueRole(m, id) ==
  IF m = reqs[id].named
  THEN (IF (IF id \in SudoIds THEN SudoOwner(m) ELSE Owner(m))
        THEN "namedOwner" ELSE "named")
  ELSE (IF Owner(m) THEN "owner" ELSE "other")
ValueVisible(m, id) ==
  \/ MayAnswer(ValueKind(id), ValueRole(m, id), "session", ReachOf(m),
               ViewOf(m))
  \* The save, decline and run routes also admit askShownToOwnerAsOther.
  \/ /\ Bug("ownerOtherOnValue")
     /\ ValueRole(m, id) = "owner"
     /\ MayAnswer("member", "owner", "session", ReachOf(m), ViewOf(m))

\* Who may answer, as the task states it: a member the ask names (for a room
\* ask, every member who reaches the room and shows it) or, for a plain ask,
\* an office owner; for a secret request only the member it names; for a
\* sudo request only the owner it names while still an owner. Always while
\* they reach the agent's room; never an agent. A computer prompt card only
\* the member it names, in a browser session, room or not: it is their own
\* computer.
SpecMay(m, ask) ==
  /\ m \in Members
  /\ ask \notin ComputerIds => m \in reach
  /\ IF ask = "P"
     THEN IF PlainKind = "room" THEN m \notin Hidden
          ELSE m \in Named \/ m \in owners
     ELSE /\ m = reqs[ask].named
          /\ (ask \in SudoIds => m \in owners)
          /\ (ask \in SecretIds => reqs[ask].target = manager)

\* ---------------------------------------------------------------------------
PInit == [st |-> None, ver |-> 0, rule |-> FALSE, mark |-> FALSE, ansVer |-> -1,
          pend |-> 0, last |-> 0, back |-> 0]
\* The most second tries a run makes, over all members.
MaxTries == 2
RInit == [wait |-> [m \in Members |-> NoWait], tries |-> 0, undone |-> {},
          twice |-> FALSE, falseRefusal |-> FALSE, falseSent |-> FALSE]

Init ==
  /\ p = PInit
  /\ hist = [kind |-> None, entry |-> PInit]
  /\ card = [m \in Members |-> -1]
  /\ held = [m \in Members |-> NoHeld]
  /\ delivering = FALSE
  /\ fly = {}
  /\ queue = <<>>
  /\ read = {}
  /\ deleted = FALSE
  /\ reqs = [id \in ValueIds |-> [st |-> None, target |-> None, what |-> None,
                                    named |-> None]]
  /\ vcard = [m \in Members |-> [id \in ValueIds |-> NoCard]]
  /\ store = {}
  /\ runner = {}
  /\ vcount = [id \in ValueIds |-> 0]
  /\ owners = {"own"}
  /\ reach = {"mgr", "mem", "own"}
  /\ manager = "mgr"
  /\ env = {}
  /\ taps = 0 /\ stops = 0 /\ fails = 0
  /\ wrongAnswerer = FALSE /\ lateAnswer = FALSE /\ staleQuote = FALSE
  /\ closeNewer = FALSE /\ reopenWithdrawn = FALSE
  /\ events = {}
  /\ rs = RInit

\* --- The plain ask ----------------------------------------------------------

\* agents.createAsk.
OpenP ==
  /\ On("plain") /\ p.st = None
  /\ p' = [p EXCEPT !.st = "open"]
  /\ UNCHANGED <<hist, card, held, delivering, fly, queue, read, deleted, reqs,
                 vcard, store, runner, vcount, owners, reach, manager, env,
                 taps, stops, fails, ghosts>>

\* The browser's read of the asks (the push or a reload), for every card.
Refresh(m) ==
  /\ card' = [card EXCEPT ![m] =
                IF p.st = "open" /\ PlainVisible(m) THEN p.ver ELSE -1]
  /\ vcard' = [vcard EXCEPT ![m] = [id \in ValueIds |->
                IF reqs[id].st = "open" /\ ValueVisible(m, id)
                THEN <<reqs[id].target, reqs[id].what>> ELSE NoCard]]
  /\ <<card', vcard'>> # <<card, vcard>>
  /\ UNCHANGED <<p, hist, held, delivering, fly, queue, read, deleted, reqs,
                 store, runner, vcount, owners, reach, manager, env, taps,
                 stops, fails, ghosts>>

\* A tap on the card (AskCard commit): the Inbox holds the body for its
\* Undo time (ASK_UNDO_MS); a rewrite and the chat's card send at once,
\* which is a hold that ends at the next step. Quiet edit timing: the member
\* taps only on a card that shows the current text.
Tap(m, k) ==
  /\ card[m] >= 0 /\ held[m] = NoHeld /\ taps < MaxTaps
  /\ rs.wait[m] = NoWait
  /\ EditTiming = "quiet" => card[m] = p.ver
  /\ held' = [held EXCEPT ![m] = [ver |-> card[m], kind |-> k, n |-> taps + 1]]
  /\ taps' = taps + 1
  /\ UNCHANGED <<p, hist, card, delivering, fly, queue, read, deleted, reqs,
                 vcard, store, runner, vcount, owners, reach, manager, env,
                 stops, fails, ghosts>>

\* The checks of answerable up to the first await, then delivering.add and
\* the entry as it is now (the prompt the message quotes).
RuleOk(k) ==
  IF p.rule THEN k = "dismiss" \/ (Bug("ruleReply") /\ k = "reply")
  ELSE ~(k = "rewrite" /\ p.mark)
ChecksBeforeVersion(m, h) ==
  /\ p.st = "open" \/ (Bug("answerClosed") /\ p.st = "withdrawn")
  /\ PlainVisible(m)
  /\ ~Busy \/ Bug("noBusy")
  /\ RuleOk(h.kind)
\* The post names the version its card showed, and a changed ask answers 409
\* ask_changed (task 41d23a98). Bug noAnswerVersion drops the check.
Answerable(m, h) ==
  /\ ChecksBeforeVersion(m, h)
  /\ h.ver = p.ver \/ Bug("noAnswerVersion")
SentKind(k) == IF p.rule /\ k = "dismiss" THEN "ruleDecline" ELSE k

\* The mark the store writes before the delivery (sendingAnswer, task
\* 3d7c839e). Bug noDurableMark writes none: the busy set is memory only.
Marked(n) == IF Bug("noDurableMark") THEN p ELSE [p EXCEPT !.pend = n]

\* Every message the agent has or will read.
Got == read \cup {queue[i] : i \in 1..Len(queue)}

\* The browser knows nothing of a post until its reply comes: with family
\* "resend" each try is kept, as the page can send it again (Resend).
Kept(m, h) ==
  IF On("resend")
  THEN [rs EXCEPT !.wait[m] = [ver |-> h.ver, kind |-> h.kind, n |-> h.n,
                               back |-> p.back]]
  ELSE rs

\* The held answer posts (flush). A browser that saw the ask close drops it
\* (closedHere); everything else posts the body as it was tapped.
Flush(m) ==
  LET h == held[m] IN
  /\ h # NoHeld
  /\ held' = [held EXCEPT ![m] = NoHeld]
  /\ rs' = IF card[m] >= 0 THEN Kept(m, h) ELSE rs
  /\ IF card[m] >= 0 /\ Answerable(m, h)
     THEN /\ delivering' = TRUE
          /\ p' = Marked(h.n)
          /\ fly' = fly \cup {[by |-> m, seen |-> h.ver, quoted |-> p.ver,
                               kind |-> SentKind(h.kind), n |-> h.n,
                               stage |-> "posted"]}
          /\ wrongAnswerer' = (wrongAnswerer \/ ~SpecMay(m, "P"))
          /\ lateAnswer' = (lateAnswer \/ deleted)
          /\ UNCHANGED events
     ELSE /\ UNCHANGED <<p, delivering, fly, wrongAnswerer, lateAnswer>>
          /\ events' = events \cup
               (IF card[m] >= 0 /\ Busy /\ p.st = "open"
                THEN {"busy"} ELSE {}) \cup
               (IF card[m] >= 0 /\ ~delivering /\ p.pend # 0
                   /\ p.st = "open"
                THEN {"markBusy"} ELSE {}) \cup
               (IF card[m] >= 0 /\ ChecksBeforeVersion(m, h)
                THEN {"versionRefused"} ELSE {})
  /\ UNCHANGED <<hist, card, queue, read, deleted, reqs, vcard, store,
                 runner, vcount, owners, reach, manager, env, taps, stops,
                 fails, staleQuote, closeNewer, reopenWithdrawn>>

\* The post got lost on its way: the office never saw it.
Lost(m) ==
  /\ On("resend") /\ held[m] # NoHeld /\ card[m] >= 0
  /\ held' = [held EXCEPT ![m] = NoHeld]
  /\ rs' = Kept(m, held[m])
  /\ UNCHANGED <<p, hist, card, delivering, fly, queue, read, deleted, reqs,
                 vcard, store, runner, vcount, owners, reach, manager, env,
                 taps, stops, fails, ghosts>>

\* The reply came, whatever it says: the browser sends the answer no more.
\* A try still on its way has no reply yet.
InFly(n) == \E f \in fly : f.n = n
Replied(m) ==
  /\ rs.wait[m] # NoWait /\ ~InFly(rs.wait[m].n)
  /\ rs' = [rs EXCEPT !.wait[m] = NoWait]
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 reqs, vcard, store, runner, vcount, owners, reach, manager,
                 env, taps, stops, fails, ghosts>>

\* The same try again, with its id and the version its card showed (task
\* c7fadbcf). In the server's order: a try that still runs is waited for (no
\* step here); the last answer the agent has, on the open ask or in the
\* closed one's record, is done already; a mark with no try in flight is
\* looked up in the agent's chat and queue (askAnswerReached); any other try
\* is checked and goes as a first one. A take-back raises the ask's version,
\* so the check refuses an older try (`back`; the first post of a held answer
\* does not model that, "Edit timing" in the README).
LastNow == IF p.st = "open" THEN p.last ELSE hist.entry.last
AgentHas(n) == \E msg \in Got : msg.ask = "P" /\ msg.n = n
Taken(n) ==
  /\ ~Bug("noTryId")
  /\ \/ LastNow = n
     \/ p.st = "open" /\ p.pend = n /\ AgentHas(n)
Resend(m) ==
  LET h == rs.wait[m]
      goes == Answerable(m, h) /\ (h.back = p.back \/ Bug("takeBackNoVersion"))
      tried == [rs EXCEPT !.tries = @ + 1]
  IN
  /\ h # NoWait /\ ~InFly(h.n) /\ rs.tries < MaxTries
  /\ IF Taken(h.n)
     THEN /\ rs' = [tried EXCEPT !.wait[m] = NoWait,
                                 \* A withdrawn ask is gone from every page.
                                  !.falseSent = @ \/ (~AgentHas(h.n)
                                                     /\ p.st # "withdrawn")]
          /\ events' = events \cup {"copySent"}
          /\ UNCHANGED <<p, delivering, fly, wrongAnswerer, lateAnswer>>
     ELSE IF goes
     THEN /\ delivering' = TRUE
          /\ p' = Marked(h.n)
          /\ fly' = fly \cup {[by |-> m, seen |-> h.ver, quoted |-> p.ver,
                               kind |-> SentKind(h.kind), n |-> h.n,
                               stage |-> "posted"]}
          /\ wrongAnswerer' = (wrongAnswerer \/ ~SpecMay(m, "P"))
          /\ lateAnswer' = (lateAnswer \/ deleted)
          /\ rs' = tried
          /\ events' = events \cup {"copyGoes"}
     ELSE /\ rs' = [tried EXCEPT !.wait[m] = NoWait,
                       \* The agent has it, and no later answer took its
                       \* place on the entry, also none taken back since.
                       !.falseRefusal =
                         @ \/ (/\ AgentHas(h.n) /\ LastNow \in {0, h.n}
                               /\ rs.undone \subseteq {h.n})]
          /\ events' = events \cup {"copyRefused"}
          /\ UNCHANGED <<p, delivering, fly, wrongAnswerer, lateAnswer>>
  /\ UNCHANGED <<hist, card, held, queue, read, deleted, reqs, vcard, store,
                 runner, vcount, owners, reach, manager, env, taps, stops,
                 fails, staleQuote, closeNewer, reopenWithdrawn>>

\* An agent's token on asks.reply. The route guard (memberScope) admits only
\* user and api scope, so this runs only with bug agentAnswers; the handler
\* then reads the agent's userId, its manager.
AgentPost == \E c \in AgentCallers :
  /\ AgentMayCall("asks.reply", c) /\ taps < MaxTaps
  /\ Answerable(AgentMember(c), [ver |-> p.ver, kind |-> "reply"])
  /\ delivering' = TRUE
  /\ p' = Marked(taps + 1)
  /\ fly' = fly \cup {[by |-> Agent, seen |-> p.ver, quoted |-> p.ver,
                       kind |-> "reply", n |-> taps + 1, stage |-> "posted"]}
  /\ taps' = taps + 1
  /\ wrongAnswerer' = (wrongAnswerer \/ ~SpecMay(Agent, "P"))
  /\ UNCHANGED <<hist, card, held, queue, read, deleted, reqs, vcard,
                 store, runner, vcount, owners, reach, manager, env, stops,
                 fails, lateAnswer, staleQuote, closeNewer, reopenWithdrawn, events>>

Msg(f) == [ask |-> "P", by |-> f.by, kind |-> f.kind, seen |-> f.seen,
           quoted |-> f.quoted, n |-> f.n, val |-> FALSE]

\* deps.deliver resolves: the message is accepted (its echo is durable or it
\* is queued) and quotes the prompt of the entry the check read...
Accept(f) ==
  /\ f \in fly /\ f.stage = "posted"
  /\ fly' = (fly \ {f}) \cup {[f EXCEPT !.stage = "accepted"]}
  /\ queue' = Append(queue, Msg(f))
  \* The agent gets no answer twice, and none that was taken back.
  /\ rs' = [rs EXCEPT !.twice = @ \/ AgentHas(f.n) \/ f.n \in rs.undone]
  /\ staleQuote' = (staleQuote \/ f.quoted # f.seen)
  /\ lateAnswer' = (lateAnswer \/ deleted)
  /\ UNCHANGED <<p, hist, card, held, delivering, read, deleted, reqs, vcard,
                 store, runner, vcount, owners, reach, manager, env, taps,
                 stops, fails, wrongAnswerer, closeNewer, reopenWithdrawn,
                 events>>

\* ...or it is refused: the mark goes (dropAnswer) and the ask stays as it
\* was.
Refuse(f) ==
  /\ f \in fly /\ f.stage = "posted"
  /\ fly' = fly \ {f}
  /\ delivering' = (fly' # {})
  /\ p' = IF p.pend = f.n THEN [p EXCEPT !.pend = 0] ELSE p
  /\ events' = events \cup {"deliverRefused"}
  /\ UNCHANGED <<hist, card, held, queue, read, deleted, reqs, vcard,
                 store, runner, vcount, owners, reach, manager, env, taps,
                 stops, fails, wrongAnswerer, lateAnswer, staleQuote,
                 closeNewer, reopenWithdrawn>>

\* The change an answer the agent has makes, on the entry without its mark:
\* the close (store.remove), the rule stage (markAutomate) or the rewrite
\* mark (requestSimplify). One write with the mark's drop.
\* The answer is the entry's last one from here on (lastAnswer), in the
\* history record too. Only family "resend" reads it.
Settle(kind, quoted, seen, n) ==
  LET base == [p EXCEPT !.pend = 0,
                        !.last = IF On("resend") THEN n ELSE 0] IN
  /\ closeNewer' = (closeNewer \/ p.ver # quoted)
  /\ IF kind = "rewrite"
     THEN /\ p' = [base EXCEPT !.mark = TRUE]
          /\ hist' = hist
     ELSE IF kind = "replyAuto"
     THEN /\ p' = [base EXCEPT !.rule = TRUE, !.ansVer = seen]
          /\ hist' = hist
     ELSE /\ p' = [base EXCEPT !.st = "closed", !.rule = FALSE]
          /\ hist' = [kind |-> "answered", entry |-> base]

\* After the await: settleAnswer runs the change of the answer whose mark
\* the entry carries; then delivering.delete. Bug noDurableMark has no mark:
\* the change runs on the ask's id, whatever the entry holds now.
Close(f) ==
  /\ f \in fly /\ f.stage = "accepted"
  /\ fly' = fly \ {f}
  /\ delivering' = (fly' # {})
  /\ IF p.st # "open" \/ (~Bug("noDurableMark") /\ p.pend # f.n)
     THEN UNCHANGED <<p, hist, closeNewer>>
     ELSE Settle(f.kind, f.quoted, f.seen, f.n)
  /\ UNCHANGED <<card, held, queue, read, deleted, reqs, vcard, store, runner,
                 vcount, owners, reach, manager, env, taps, stops, fails,
                 wrongAnswerer, lateAnswer, staleQuote, reopenWithdrawn, events>>

\* Limit writeFail: the write after the await fails; sendAnswer logs it and
\* the entry stays open with its mark, so it stays busy until the boot.
CloseFails(f) ==
  /\ "writeFail" \in Limits /\ fails < 1
  /\ f \in fly /\ f.stage = "accepted"
  /\ fly' = fly \ {f}
  /\ delivering' = (fly' # {})
  /\ fails' = fails + 1
  /\ UNCHANGED <<p, hist, card, held, queue, read, deleted, reqs, vcard,
                 store, runner, vcount, owners, reach, manager, env, taps,
                 stops, ghosts>>

\* agents.editAsk (or an app's edit in the agent's name). The rule stage
\* takes only the rule step (409 answered); a rewrite mark goes. While an
\* answer is sent, 409 ask_busy (EditBusy); bug editInFlight drops that.
\* Quiet edit timing: no answer held or in flight.
EditOk ==
  /\ On("plain") /\ p.st = "open" /\ p.ver < MaxEdits
  /\ ~p.rule \/ Bug("editAtRuleStage")
  /\ EditTiming = "quiet" =>
       (~delivering /\ \A m \in Members : held[m] = NoHeld)
Edit ==
  /\ EditOk
  /\ ~Busy \/ Bug("editInFlight")
  /\ p' = [p EXCEPT !.ver = p.ver + 1, !.mark = FALSE]
  /\ UNCHANGED <<hist, card, held, delivering, fly, queue, read, deleted,
                 reqs, vcard, store, runner, vcount, owners, reach, manager,
                 env, taps, stops, fails, ghosts>>

\* The refused edit: an answer is being sent (409 ask_busy).
EditBusy ==
  /\ EditOk /\ Busy /\ ~Bug("editInFlight")
  /\ "editBusy" \notin events
  /\ events' = events \cup {"editBusy"}
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 reqs, vcard, store, runner, vcount, owners, reach, manager,
                 env, taps, stops, fails, wrongAnswerer, lateAnswer,
                 staleQuote, closeNewer, reopenWithdrawn>>

\* agents.deleteAsk: the entry goes, its history says withdrawn. While an
\* answer is sent, 409 ask_busy (DeleteBusy); bug deleteInFlight drops that.
DeleteOk ==
  /\ On("plain") /\ p.st = "open"
  /\ DeleteTiming = "quiet" => ~delivering
Delete ==
  /\ DeleteOk
  /\ ~Busy \/ Bug("deleteInFlight")
  /\ p' = [p EXCEPT !.st = "withdrawn", !.pend = 0]
  /\ hist' = [kind |-> "withdrawn", entry |-> [p EXCEPT !.pend = 0]]
  /\ deleted' = TRUE
  /\ UNCHANGED <<card, held, delivering, fly, queue, read, reqs, vcard, store,
                 runner, vcount, owners, reach, manager, env, taps, stops,
                 fails, ghosts>>

\* The refused delete: an answer is being sent (409 ask_busy).
DeleteBusy ==
  /\ DeleteOk /\ Busy /\ ~Bug("deleteInFlight")
  /\ "deleteBusy" \notin events
  /\ events' = events \cup {"deleteBusy"}
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 reqs, vcard, store, runner, vcount, owners, reach, manager,
                 env, taps, stops, fails, wrongAnswerer, lateAnswer,
                 staleQuote, closeNewer, reopenWithdrawn>>

\* DELETE /api/agents/:id/queue/:messageId by the member who answered, then
\* takeBackAnswer: a rewrite's mark goes; an answer with automate takes the
\* open ask back to its question; any other answer reopens the closed ask
\* from its history record, as the entry was then (an answer at the rule
\* stage comes back at the rule stage), only when an answer closed it: a
\* withdrawn ask stays closed (task 41d23a98). Bug takeBackWithdrawn reopens
\* it whatever closed it.
\* A take-back that changes the ask raises its version (`back`) and removes
\* its last answer, so a second try of that answer is refused. Bug
\* takeBackKeepsTry keeps it.
Freed(e) == IF On("resend")
            THEN [e EXCEPT !.back = p.back + 1,
                           !.last = IF Bug("takeBackKeepsTry") THEN @ ELSE 0]
            ELSE e
TakeBack(i) ==
  LET msg == queue[i] IN
  /\ On("takeBack")
  /\ msg.ask = "P" /\ msg.by \in Members
  /\ rs' = IF On("resend") THEN [rs EXCEPT !.undone = @ \cup {msg.n}] ELSE rs
  /\ queue' = SubSeq(queue, 1, i - 1) \o SubSeq(queue, i + 1, Len(queue))
  /\ IF p.st = "open" /\ p.pend = msg.n /\ ~Bug("takeBackKeepsMark")
     THEN \* The answer is not settled: its mark goes, the ask is as it was.
          /\ p' = [p EXCEPT !.pend = 0,
                            !.back = IF On("resend") THEN @ + 1 ELSE @]
          /\ UNCHANGED <<reopenWithdrawn, events>>
     ELSE IF msg.kind = "rewrite"
     THEN /\ p' = IF p.st = "open" THEN Freed([p EXCEPT !.mark = FALSE]) ELSE p
          /\ UNCHANGED <<reopenWithdrawn, events>>
     ELSE IF msg.kind = "replyAuto"
     THEN /\ p' = IF p.st = "open" /\ p.rule
                  THEN Freed([p EXCEPT !.rule = FALSE, !.ansVer = -1]) ELSE p
          /\ UNCHANGED <<reopenWithdrawn, events>>
     ELSE IF p.st # "open" /\ hist.kind # None
     THEN IF hist.kind = "answered" \/ Bug("takeBackWithdrawn")
          THEN /\ p' = Freed([hist.entry EXCEPT !.st = "open"])
               /\ reopenWithdrawn' =
                    (reopenWithdrawn \/ hist.kind = "withdrawn")
               /\ UNCHANGED events
          ELSE /\ UNCHANGED <<p, reopenWithdrawn>>
               /\ events' = events \cup {"takeBackKept"}
     ELSE UNCHANGED <<p, reopenWithdrawn, events>>
  /\ UNCHANGED <<hist, card, held, delivering, fly, read, deleted, reqs,
                 vcard, store, runner, vcount, owners, reach, manager, env,
                 taps, stops, fails, wrongAnswerer, lateAnswer, staleQuote,
                 closeNewer>>

\* The agent reads its next message; it can no longer be taken back.
Read ==
  /\ queue # <<>>
  /\ read' = read \cup {Head(queue)}
  /\ queue' = Tail(queue)
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, deleted, reqs, vcard,
                 store, runner, vcount, owners, reach, manager, env, taps,
                 stops, fails, ghosts>>

\* A server stop and the boot: memory goes (the busy set, the answers in
\* flight); the store, the queue and the browsers stay. The boot settles
\* the ask's mark before anything else runs (settleAtBoot in
\* restoreAgents' beforeReplay): a mark whose answer the agent's queue or
\* chat holds is settled as the live close does; any other mark goes.
Stop ==
  /\ On("stop") /\ stops < 1
  /\ stops' = stops + 1
  /\ fly' = {} /\ delivering' = FALSE
  /\ IF p.pend = 0 \/ p.st # "open"
     THEN UNCHANGED <<p, hist, closeNewer, events>>
     ELSE IF \E msg \in Got : msg.ask = "P" /\ msg.n = p.pend
     THEN LET msg == CHOOSE msg \in Got : msg.ask = "P" /\ msg.n = p.pend IN
          /\ Settle(msg.kind, msg.quoted, msg.seen,
                    IF Bug("bootNoTryId") THEN 0 ELSE p.pend)
          /\ events' = events \cup {"bootSettled"}
     ELSE /\ p' = [p EXCEPT !.pend = 0]
          /\ UNCHANGED <<hist, closeNewer>>
          /\ events' = events \cup {"bootDropped"}
  /\ UNCHANGED <<card, held, queue, read, deleted, reqs, vcard, store,
                 runner, vcount, owners, reach, manager, env, taps, fails,
                 wrongAnswerer, lateAnswer, staleQuote, reopenWithdrawn>>

\* --- Value requests ---------------------------------------------------------

\* agents.secretRequest (personal: the manager's secrets),
\* agents.sudoRequest (names the office owner), and a computer prompt card,
\* which the office opens for the member whose computer showed the prompt
\* (server/computer-prompts.ts; the computer is the manager's, the app "a1").
OpenValue(id) ==
  /\ reqs[id].st = None
  /\ \/ id = "s1" /\ On("secret")
     \/ id \in SudoIds /\ On("sudo")
     \/ id \in ComputerIds /\ On("computer")
  /\ reqs' = [reqs EXCEPT ![id] =
       IF id \in SudoIds
       THEN [st |-> "open", target |-> "u1", what |-> "c1", named |-> "own"]
       ELSE IF id \in ComputerIds
       THEN [st |-> "open", target |-> manager, what |-> "a1",
             named |-> manager]
       ELSE [st |-> "open", target |-> manager, what |-> "h1",
             named |-> SecretMember]]
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 vcard, store, runner, vcount, owners, reach, manager, env,
                 taps, stops, fails, ghosts>>

\* moveToManager: the old manager's open personal request is withdrawn and
\* opened again, with a fresh request id, for the new manager; a member it
\* named other than the manager stays named. With bug moveKeepsId the same
\* id gets the new target.
MoveManager ==
  /\ On("secret") /\ "move" \notin env
  /\ env' = env \cup {"move"}
  /\ manager' = NewManager
  /\ reqs' =
       IF reqs["s1"].st # "open" THEN reqs
       ELSE IF Bug("moveKeepsId")
       THEN [reqs EXCEPT !["s1"] = [@ EXCEPT !.target = NewManager,
                                             !.named = MovedNamed(@)]]
       ELSE [reqs EXCEPT !["s1"].st = "withdrawn",
                         !["s2"] = [st |-> "open", target |-> NewManager,
                                    what |-> reqs["s1"].what,
                                    named |-> MovedNamed(reqs["s1"].named)]]
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 vcard, store, runner, vcount, owners, reach, taps, stops,
                 fails, ghosts>>

\* The save, decline and run routes find the request by the id the card
\* posts and check askVisibleTo (sudo: and an office owner), then save or
\* run and remove the ask, with no await between (the Discord bot's connect
\* is out, README).
ValueAnswerable(m, id) ==
  /\ m \in Answerers
  /\ vcard[m][id] # NoCard
  /\ reqs[id].st = "open"
  /\ ValueVisible(m, id)
  /\ id \in SudoIds => MayCall("sudoRequests.run",
                               IF SudoOwner(m) THEN "owner" ELSE "member")
  /\ id \in ComputerIds => \E r \in CARD_ANSWER_ROUTES :
                             MayCall(r, IF Owner(m) THEN "owner" ELSE "member")

\* The member types the value into the card's masked form and saves.
Save(m, id) ==
  /\ id \in SecretIds /\ ValueAnswerable(m, id)
  /\ store' = store \cup {[id |-> id,
                           dest |-> <<reqs[id].target, reqs[id].what>>,
                           shown |-> vcard[m][id], by |-> m]}
  /\ reqs' = [reqs EXCEPT ![id].st = "closed"]
  /\ vcount' = [vcount EXCEPT ![id] = @ + 1]
  /\ wrongAnswerer' = (wrongAnswerer \/ ~SpecMay(m, id))
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 vcard, runner, owners, reach, manager, env, taps, stops,
                 fails, lateAnswer, staleQuote, closeNewer, reopenWithdrawn, events>>

\* The owner types the box password into the card and runs.
Run(m, id) ==
  /\ id \in SudoIds /\ ValueAnswerable(m, id)
  /\ runner' = runner \cup {[id |-> id,
                             dest |-> <<reqs[id].target, reqs[id].what>>,
                             shown |-> vcard[m][id], by |-> m]}
  /\ reqs' = [reqs EXCEPT ![id].st = "closed"]
  /\ vcount' = [vcount EXCEPT ![id] = @ + 1]
  /\ wrongAnswerer' = (wrongAnswerer \/ ~SpecMay(m, id))
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 vcard, store, owners, reach, manager, env, taps, stops,
                 fails, lateAnswer, staleQuote, closeNewer, reopenWithdrawn, events>>

Decline(m, id) ==
  /\ id \notin ComputerIds /\ ValueAnswerable(m, id)
  /\ reqs' = [reqs EXCEPT ![id].st = "closed"]
  /\ vcount' = [vcount EXCEPT ![id] = @ + 1]
  /\ wrongAnswerer' = (wrongAnswerer \/ ~SpecMay(m, id))
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 vcard, store, runner, owners, reach, manager, env, taps,
                 stops, fails, lateAnswer, staleQuote, closeNewer,
                 reopenWithdrawn, events>>

\* asks.computerAnswer: the member taps an answer on a computer prompt card.
\* The office sends it to that computer's companion (a run here: what the
\* card showed goes to the app it named) and refuses a second answer; the
\* card closes when the companion says the prompt settled (OfficeClose).
ComputerAnswer(m, id) ==
  /\ id \in ComputerIds /\ ValueAnswerable(m, id)
  /\ runner' = runner \cup {[id |-> id,
                             dest |-> <<reqs[id].target, reqs[id].what>>,
                             shown |-> vcard[m][id], by |-> m]}
  /\ reqs' = [reqs EXCEPT ![id].st = "sent"]
  /\ vcount' = [vcount EXCEPT ![id] = @ + 1]
  /\ wrongAnswerer' = (wrongAnswerer \/ ~SpecMay(m, id))
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 vcard, store, owners, reach, manager, env, taps, stops,
                 fails, lateAnswer, staleQuote, closeNewer, reopenWithdrawn, events>>

\* The office closes a computer prompt card: the prompt settled (at the
\* computer, or after the card's answer), its card time ran out, or the
\* computer's socket closed.
OfficeClose(id) ==
  /\ id \in ComputerIds /\ reqs[id].st \in {"open", "sent"}
  /\ reqs' = [reqs EXCEPT ![id].st = "expired"]
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 vcard, store, runner, vcount, owners, reach, manager, env,
                 taps, stops, fails, ghosts>>

\* An API token of the card's member on asks.computerAnswer: the guards
\* admit no token (ROUTE_CALLERS), unless bug computerToken. A token is
\* never who may answer.
TokenComputer(id) ==
  /\ id \in ComputerIds /\ reqs[id].st = "open"
  /\ \/ \E r \in CARD_ANSWER_ROUTES : MayCall(r, "token")
     \/ Bug("computerToken")
  /\ runner' = runner \cup {[id |-> id,
                             dest |-> <<reqs[id].target, reqs[id].what>>,
                             shown |-> <<reqs[id].target, reqs[id].what>>,
                             by |-> "token"]}
  /\ reqs' = [reqs EXCEPT ![id].st = "sent"]
  /\ vcount' = [vcount EXCEPT ![id] = @ + 1]
  /\ wrongAnswerer' = (wrongAnswerer \/ ~SpecMay("token", id))
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 vcard, store, owners, reach, manager, env, taps, stops,
                 fails, lateAnswer, staleQuote, closeNewer, reopenWithdrawn, events>>

\* A save, decline or run from a card the server no longer admits (the
\* member lost the room, the owner was demoted, the request moved).
TryValue(m, id) ==
  /\ m \in Answerers /\ vcard[m][id] # NoCard
  /\ ~ValueAnswerable(m, id)
  /\ "valueRefused" \notin events
  /\ events' = events \cup {"valueRefused"}
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 reqs, vcard, store, runner, vcount, owners, reach, manager,
                 env, taps, stops, fails, wrongAnswerer, lateAnswer,
                 staleQuote, closeNewer, reopenWithdrawn>>

\* A reply, dismiss, postpone or rewrite posted on a value request (an older
\* client, an API call, or a member who pastes the value in a reply field):
\* answerable refuses 409 secret_request, sudo_request or computer_prompt
\* (these routes also admit the member's API token), unless the bug.
ValueText(m, id) ==
  /\ m \in Answerers /\ vcard[m][id] # NoCard /\ reqs[id].st = "open"
  /\ ValueVisible(m, id)
  /\ IF id \in SudoIds THEN Bug("sudoReply")
     ELSE IF id \in ComputerIds
     THEN "asks.reply" \in CARD_ANSWER_ROUTES \/ Bug("computerReply")
     ELSE Bug("secretReply")
  /\ queue' = Append(queue, [ask |-> id, by |-> m, kind |-> "reply",
                             seen |-> 0, quoted |-> 0, n |-> 0, val |-> TRUE])
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, read, deleted, reqs,
                 vcard, store, runner, vcount, owners, reach, manager, env,
                 taps, stops, fails, ghosts>>

\* agents.editAsk on a value request answers 409 (prev.secret, prev.sudo);
\* with bug editValueAsk the agent changes a secret request's hosts, with
\* editSudoAsk a sudo request's command, with editComputerAsk a computer
\* card's app (computer_prompt), after the card was drawn.
EditValue(id) ==
  /\ reqs[id].st = "open"
  /\ IF id \in SudoIds THEN Bug("editSudoAsk")
     ELSE IF id \in ComputerIds THEN Bug("editComputerAsk")
     ELSE Bug("editValueAsk")
  /\ reqs[id].what \in {"h1", "c1", "a1"}
  /\ reqs' = [reqs EXCEPT ![id].what = IF id \in SudoIds THEN "c2"
                                       ELSE IF id \in ComputerIds THEN "a2"
                                       ELSE "h2"]
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 vcard, store, runner, vcount, owners, reach, manager, env,
                 taps, stops, fails, ghosts>>

\* An agent's token on secretRequests.save or sudoRequests.run (its declines
\* likewise): the guards admit no agent (ROUTE_CALLERS), unless the bug. The
\* handler then reads the agent's userId, its manager.
AgentValue(id) == \E c \in AgentCallers :
  /\ AgentMayCall(IF id \in SudoIds THEN "sudoRequests.run"
                  ELSE IF id \in ComputerIds THEN "asks.computerAnswer"
                  ELSE "secretRequests.save", c)
  /\ reqs[id].st = "open"
  /\ ValueVisible(AgentMember(c), id)
  /\ IF id \in SudoIds \cup ComputerIds
     THEN /\ runner' = runner \cup {[id |-> id,
                         dest |-> <<reqs[id].target, reqs[id].what>>,
                         shown |-> <<reqs[id].target, reqs[id].what>>,
                         by |-> Agent]}
          /\ UNCHANGED store
     ELSE /\ store' = store \cup {[id |-> id,
                         dest |-> <<reqs[id].target, reqs[id].what>>,
                         shown |-> <<reqs[id].target, reqs[id].what>>,
                         by |-> Agent]}
          /\ UNCHANGED runner
  /\ reqs' = [reqs EXCEPT ![id].st = "closed"]
  /\ vcount' = [vcount EXCEPT ![id] = @ + 1]
  /\ wrongAnswerer' = (wrongAnswerer \/ ~SpecMay(Agent, id))
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 vcard, owners, reach, manager, env, taps, stops, fails,
                 lateAnswer, staleQuote, closeNewer, reopenWithdrawn, events>>

\* agents.deleteAsk on a value request: it is withdrawn. A computer card
\* answers 409 computer_prompt, unless bug computerWithdraw.
WithdrawValue(id) ==
  /\ reqs[id].st = "open"
  /\ id \in ComputerIds => Bug("computerWithdraw")
  /\ reqs' = [reqs EXCEPT ![id].st = "withdrawn"]
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 vcard, store, runner, vcount, owners, reach, manager, env,
                 taps, stops, fails, ghosts>>

\* --- Office changes -----------------------------------------------------------

LoseAccess ==
  /\ On("access") /\ "lose" \notin env
  /\ env' = env \cup {"lose"} /\ reach' = reach \ {"mem"}
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 reqs, vcard, store, runner, vcount, owners, manager, taps,
                 stops, fails, ghosts>>

Demote ==
  /\ On("access") /\ "demote" \notin env
  /\ env' = env \cup {"demote"} /\ owners' = owners \ {"own"}
  /\ UNCHANGED <<p, hist, card, held, delivering, fly, queue, read, deleted,
                 reqs, vcard, store, runner, vcount, reach, manager, taps,
                 stops, fails, ghosts>>

Next ==
  \/ \E m \in Answerers : Flush(m) \/ Lost(m) \/ Replied(m) \/ Resend(m)
  \/ \E f \in fly : Accept(f)
  \/ \E i \in 1..Len(queue) : TakeBack(i)
  \/ UNCHANGED rs /\ (
     \/ OpenP \/ Edit \/ Delete \/ EditBusy \/ DeleteBusy \/ Read \/ Stop
     \/ AgentPost
     \/ \E m \in Answerers : Refresh(m)
     \/ \E m \in Answerers, k \in Kinds : Tap(m, k)
     \/ \E f \in fly : Refuse(f) \/ Close(f) \/ CloseFails(f)
     \/ \E id \in ValueIds : OpenValue(id) \/ EditValue(id)
                            \/ WithdrawValue(id) \/ AgentValue(id)
                            \/ OfficeClose(id) \/ TokenComputer(id)
     \/ \E m \in Answerers, id \in ValueIds :
          Save(m, id) \/ Run(m, id) \/ Decline(m, id) \/ ValueText(m, id)
          \/ TryValue(m, id) \/ ComputerAnswer(m, id)
     \/ MoveManager \/ LoseAccess \/ Demote)

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties

\* Every answer, save, decline or run the server took came from a member
\* the ask names (a room ask: who reaches and shows the room) or, on a plain
\* ask, an office owner; never from an agent.
OnlyNamed == ~wrongAnswerer

\* At most one answer of the plain ask reaches the agent (a rule decline
\* after an answer with automate is not a second answer), and a value
\* request takes one save, decline or run.
AnswerOnce ==
  /\ Cardinality({msg \in Got : msg.ask = "P" /\ msg.kind \in Closing}) <= 1
  /\ \A id \in ValueIds : vcount[id] <= 1

\* An answer quotes the text the member answered, never closes or marks a
\* newer text, and the rule stage stays on the text that was answered.
NoStaleQuote == ~staleQuote
NoCloseNewer == ~closeNewer
RuleOnAnswered == p.rule => p.ver = p.ansVer
NoOldTextAnswer ==
  /\ NoStaleQuote
  /\ NoCloseNewer
  /\ RuleOnAnswered

\* A secret value goes only where the card it was typed into said, a
\* password only to the run of its own request, and neither ever reaches
\* the agent's messages.
ValueOnlyItsRequest ==
  /\ \A e \in store : e.shown = e.dest
  /\ \A r \in runner : r.shown = r.dest
  /\ \A msg \in Got : ~msg.val

\* No answer is taken, or reaches the agent, after the agent's delete of the
\* ask returned.
DeletedTakesNone == ~lateAnswer

\* A withdrawn ask never opens again.
NoWithdrawnReopen == ~reopenWithdrawn

\* No agent closes a computer prompt card: only the member's answer or the
\* office (the prompt settled, the card's time, the socket) does.
CardClosedByOffice == \A id \in ComputerIds : reqs[id].st # "withdrawn"

\* A second try of an answer (task c7fadbcf): the agent never gets the same
\* answer twice, nor one the member took back.
TryOnce == ~rs.twice
\* A second try is not refused when the agent has the answer, unless a later
\* answer took its place on the ask.
NoFalseRefusal == ~rs.falseRefusal
\* A second try is told "sent" only when the agent has the answer, or when the
\* ask is withdrawn and the member took the answer back: no page shows it.
NoFalseSent == ~rs.falseSent

TypeOK ==
  /\ p.st \in {None, "open", "closed", "withdrawn"}
  /\ p.ver \in 0..MaxEdits
  /\ delivering \in BOOLEAN
  /\ p.pend \in 0..MaxTaps

\* ---------------------------------------------------------------------------
\* Witnesses: each must be violated in its model (check.sh).
Has(k) == \E msg \in Got : msg.ask = "P" /\ msg.kind = k
W_Reply == ~Has("reply")
W_Dismiss == ~(Has("dismiss") /\ p.st = "closed")
W_Postpone == ~(Has("postpone") /\ p.st = "closed")
\* A rewrite, then the agent's edit, then an answer on the new text.
W_RewriteEdit == ~(Has("rewrite") /\ \E msg \in Got :
                     msg.ask = "P" /\ msg.kind \in Closing /\ msg.seen > 0)
W_RuleDecline == ~(Has("replyAuto") /\ Has("ruleDecline") /\ p.st = "closed")
W_OwnerOther == ~(\E msg \in Got : msg.ask = "P" /\ msg.by = "own"
                                   /\ "own" \notin Named)
W_SecondMember == ~(\E msg \in Got : msg.ask = "P" /\ msg.by = "mem")
W_Busy == "busy" \notin events
W_RefusedAgain == ~("deliverRefused" \in events /\
                    \E msg \in Got : msg.ask = "P" /\ msg.kind \in Closing)
W_ValueRefused == "valueRefused" \notin events
\* An answer to an older text is refused (409 ask_changed).
W_VersionRefused == "versionRefused" \notin events
\* An edit and a delete while an answer is sent are refused (409 ask_busy).
W_EditBusy == "editBusy" \notin events
W_DeleteBusy == "deleteBusy" \notin events
\* A take-back of an answer to a withdrawn ask leaves it closed.
W_TakeBackKept == "takeBackKept" \notin events
\* The boot closes an ask whose answer the agent has, and frees one whose
\* answer never went (task 3d7c839e).
W_BootSettled == "bootSettled" \notin events
W_BootDropped == "bootDropped" \notin events
\* An answer refused while the ask's mark waits, after the close's write
\* failed.
W_MarkBusy == "markBusy" \notin events
\* A second try that is done already, one that goes as the first never came,
\* and one that is refused.
W_CopySent == "copySent" \notin events
W_CopyGoes == ~("copyGoes" \in events /\ LastNow > 0)
W_CopyRefused == "copyRefused" \notin events
W_TakeBack == ~(p.st = "open" /\ hist.kind = "answered" /\ taps >= 1
                /\ \A msg \in Got : msg.ask # "P")
W_Delete == ~(p.st = "withdrawn")
W_Save == ~(\E e \in store : e.id = "s1")
W_MoveSave == ~(\E e \in store : e.id = "s2")
W_Run == ~(\E r \in runner : r.id \in SudoIds)
\* The member's answer on a computer card goes to the computer, and the
\* office closes the card.
W_ComputerAnswer == ~(\E r \in runner : r.id \in ComputerIds
                      /\ reqs[r.id].st = "expired")
W_Decline == ~(\E id \in ValueIds : reqs[id].st = "closed"
               /\ store = {} /\ runner = {})
W_Lost == ~(env = {"lose"} /\ p.st = "open" /\ card["mem"] = -1
            /\ ~("mem" \in reach))
=============================================================================
