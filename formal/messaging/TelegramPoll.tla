----------------------------- MODULE TelegramPoll -----------------------------
(***************************************************************************)
(* The Telegram poll loop, its read position and its seen list, while a    *)
(* member changes the bot, disconnects it, or the office restarts. The     *)
(* chat's route is out of this module: it exists at every step. See        *)
(* formal/messaging/README.md.                                             *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

\* BEGIN CONFORMANCE
\* Who numbers the messages of a chat, so what a seen key names besides the
\* chat and the message id: <<chat type, scope>> (telegram/inbound.ts
\* updateKey). "bot": the key holds the bot id. "chat": it does not.
KEY_SCOPE == {
  <<"private", "bot">>, <<"group", "bot">>,
  <<"supergroup", "chat">>, <<"channel", "chat">>
}
\* END CONFORMANCE

CONSTANTS
    Bugs,        \* defects put back (README "Mutants")
    MaxPrivate,  \* private messages to each bot
    MaxShared,   \* posts in the supergroup that holds both bots
    MaxSteps,    \* connects, disconnects and restarts per behaviour
    NLoops       \* loop slots; an ended loop frees its slot

Bug(b) == b \in Bugs

Bots == {"A", "B"}
None == "none"
Slots == 1..NLoops
\* Bot A's update ids are far above bot B's, as those of two real bots can be.
FirstUpdate(b) == IF b = "A" THEN 10 ELSE 1

VARIABLES
    tg,      \* bot -> the updates Telegram holds for it
    nPriv,   \* bot -> private messages so far; Telegram's count for that bot
    nShared, \* posts in the supergroup so far; one count for all bots
    nUpd,    \* bot -> its updates so far
    stored,  \* bot.json: a bot or None
    offset,  \* offset.json
    seen,    \* seen.json, and the one ring of the member's record
    rec,     \* the member's record: a disconnect ends it
    cur,     \* the slot of the member's current loop, or 0
    loop,    \* slot -> the loop
    heard,   \* message -> hand-overs since the last disconnect
    ever,    \* the messages ever handed over
    steps,
    bad,     \* the forbidden events that happened (tags)
    wit      \* the witness events that happened (tags)

vars == <<tg, nPriv, nShared, nUpd, stored, offset, seen, rec, cur, loop,
          heard, ever, steps, bad, wit>>

\* A message a person wrote. A post in the supergroup is one message, and each
\* bot gets an update of it.
Messages ==
  ([type : {"private"}, to : Bots, mid : 1..MaxPrivate])
  \cup ([type : {"supergroup"}, to : {"both"}, mid : 1..MaxShared])

\* st: "none" (a free slot), "due" (the next poll is scheduled), "open" (a
\* poll is open), "hand" (a batch is handed over), "dead" (409).
\* down: the head of the batch passed the first look, its file downloads.
NoLoop == [st |-> "none", bot |-> "A", rec |-> 0, retired |-> FALSE,
           from |-> 0, batch |-> {}, top |-> 0, down |-> FALSE]
NewLoop(b, r) == [NoLoop EXCEPT !.st = "due", !.bot = b, !.rec = r]

Init ==
  /\ tg = [b \in Bots |-> {}]
  /\ nPriv = [b \in Bots |-> 0]
  /\ nShared = 0
  /\ nUpd = [b \in Bots |-> 0]
  /\ stored = "A"
  /\ offset = 0
  /\ seen = {}
  /\ rec = 1
  /\ cur = 1
  /\ loop = [l \in Slots |-> IF l = 1 THEN NewLoop("A", 1) ELSE NoLoop]
  /\ heard = [m \in Messages |-> 0]
  /\ ever = {}
  /\ steps = 0
  /\ bad = {}
  /\ wit = {}

\* ---------------------------------------------------------------------------
\* Telegram.

Update(b, m) == [upd |-> FirstUpdate(b) + nUpd[b], msg |-> m]

Write(b) ==
  /\ nPriv[b] < MaxPrivate
  /\ nPriv' = [nPriv EXCEPT ![b] = @ + 1]
  /\ nUpd' = [nUpd EXCEPT ![b] = @ + 1]
  /\ tg' = [tg EXCEPT ![b] = @ \cup
       {Update(b, [type |-> "private", to |-> b, mid |-> nPriv[b] + 1])}]
  /\ UNCHANGED <<nShared, stored, offset, seen, rec, cur, loop, heard, ever,
                 steps, bad, wit>>

Post ==
  /\ nShared < MaxShared
  /\ nShared' = nShared + 1
  /\ nUpd' = [b \in Bots |-> nUpd[b] + 1]
  /\ tg' = [b \in Bots |-> tg[b] \cup
       {Update(b, [type |-> "supergroup", to |-> "both", mid |-> nShared + 1])}]
  /\ UNCHANGED <<nPriv, stored, offset, seen, rec, cur, loop, heard, ever,
                 steps, bad, wit>>

\* ---------------------------------------------------------------------------
\* The loop (transport.ts cycle).

Others(l) == {k \in Slots \ {l} : loop[k].st = "open" /\ loop[k].bot = loop[l].bot}

\* getUpdates. Telegram forgets every update below the position, and ends
\* another open poll of the same bot with a 409.
Poll(l) ==
  LET b == loop[l].bot
      gone == {u \in tg[b] : u.upd < offset}
  IN /\ loop[l].st = "due"
     /\ tg' = [tg EXCEPT ![b] = @ \ gone]
     /\ loop' = [k \in Slots |->
          IF k = l THEN [loop[l] EXCEPT !.st = "open", !.from = offset]
          ELSE IF k \in Others(l) THEN [loop[k] EXCEPT !.st = "dead"]
          ELSE loop[k]]
     /\ bad' = bad
          \cup (IF \E u \in gone : u.msg \notin ever THEN {"forgotten"} ELSE {})
          \cup (IF Others(l) # {} THEN {"twoPolls"} ELSE {})
     /\ UNCHANGED <<nPriv, nShared, nUpd, stored, offset, seen, rec, cur, heard,
                    ever, steps, wit>>

Ready(l) == {u \in tg[loop[l].bot] : u.upd >= loop[l].from}

Answer(l) ==
  /\ loop[l].st = "open"
  /\ loop' = [loop EXCEPT ![l] =
       IF Ready(l) = {} THEN [@ EXCEPT !.st = "due"]   \* 25 quiet seconds
       ELSE [@ EXCEPT !.st = "hand", !.batch = Ready(l),
                      !.top = (CHOOSE u \in Ready(l) :
                                 \A v \in Ready(l) : v.upd <= u.upd).upd]]
  /\ UNCHANGED <<tg, nPriv, nShared, nUpd, stored, offset, seen, rec, cur,
                 heard, ever, steps, bad, wit>>

\* ---------------------------------------------------------------------------
\* The hand-over (inbound.ts one).

Scope(type) ==
  IF type = "private" /\ Bug("keyNoBot") THEN "chat"
  ELSE IF type = "supergroup" /\ Bug("botInSharedKey") THEN "bot"
  ELSE (CHOOSE row \in KEY_SCOPE : row[1] = type)[2]

Key(b, m) == <<m.type, IF Scope(m.type) = "bot" THEN b ELSE None, m.mid>>

\* supervisor.ts mayHandOver: the member did not disconnect this bot, and no
\* newer loop of the same bot reads the message too.
MayHandOver(l) ==
  \/ Bug("noDisconnectCheck")
  \/ /\ loop[l].rec = rec /\ cur # 0
     /\ \/ cur = l
        \/ loop[cur].bot # loop[l].bot
        \/ Bug("oldLoopKeeps")

Head(l) == CHOOSE u \in loop[l].batch : \A v \in loop[l].batch : u.upd <= v.upd
Next1(l) == [loop[l] EXCEPT !.batch = @ \ {Head(l)}, !.down = FALSE]

\* Before the download.
Look(l) ==
  /\ loop[l].st = "hand" /\ loop[l].batch # {} /\ ~loop[l].down
  /\ loop' = [loop EXCEPT ![l] =
       IF MayHandOver(l) /\ Key(loop[l].bot, Head(l).msg) \notin seen
         THEN [@ EXCEPT !.down = TRUE] ELSE Next1(l)]
  /\ UNCHANGED <<tg, nPriv, nShared, nUpd, stored, offset, seen, rec, cur,
                 heard, ever, steps, bad, wit>>

\* After the download: the same two looks, then the hand-over and the seen
\* mark in one step (no await between them).
HandOver(l) ==
  LET m == Head(l).msg
      k == Key(loop[l].bot, m)
      go == MayHandOver(l) /\ (k \notin seen \/ Bug("noSecondLook"))
  IN /\ loop[l].st = "hand" /\ loop[l].down
     /\ loop' = [loop EXCEPT ![l] = Next1(l)]
     /\ IF go
          THEN /\ heard' = [heard EXCEPT ![m] = @ + 1]
               /\ ever' = ever \cup {m}
               /\ seen' = seen \cup {k}
               /\ bad' = bad \cup
                    (IF loop[l].rec # rec THEN {"afterDisconnect"} ELSE {})
               /\ wit' = wit \cup
                    (IF loop[l].retired THEN {"oldBatch"} ELSE {"handOver"})
          ELSE /\ wit' = wit \cup
                    (IF ~MayHandOver(l) THEN {"leftToNewLoop"} ELSE {"seenSince"})
               /\ UNCHANGED <<heard, ever, seen, bad>>
     /\ UNCHANGED <<tg, nPriv, nShared, nUpd, stored, offset, rec, cur, steps>>

\* The batch is done: the loop writes the position and schedules its next
\* poll. A retired loop does neither.
Finish(l) ==
  /\ loop[l].st = "hand" /\ loop[l].batch = {}
  /\ offset' = IF ~loop[l].retired \/ Bug("retiredWrites")
                 THEN loop[l].top + 1 ELSE offset
  /\ loop' = [loop EXCEPT ![l] =
       IF ~loop[l].retired \/ Bug("retiredPolls")
         THEN [@ EXCEPT !.st = "due", !.top = 0] ELSE NoLoop]
  /\ UNCHANGED <<tg, nPriv, nShared, nUpd, stored, seen, rec, cur, heard, ever,
                 steps, bad, wit>>

\* ---------------------------------------------------------------------------
\* The member and the office (supervisor.ts).

Step == steps < MaxSteps /\ steps' = steps + 1

\* retire(): the open poll is aborted and the timer is cleared; a batch in
\* hand goes on.
Retired(lp) ==
  [l \in Slots |->
     IF lp[l].st = "hand" THEN [lp[l] EXCEPT !.retired = TRUE]
     ELSE IF lp[l].st = "due" /\ lp[l].retired THEN lp[l]  \* Bug retiredPolls
     ELSE NoLoop]

Free(lp) == {l \in Slots : lp[l].st = "none"}

Connect(b) ==
  LET left == Retired(loop) IN
  /\ Step
  /\ Free(left) # {}
  /\ LET n == CHOOSE l \in Free(left) : \A k \in Free(left) : l <= k IN
     /\ stored' = b
     /\ offset' = IF stored = b THEN offset ELSE 0
     /\ cur' = n
     /\ loop' = [left EXCEPT ![n] = NewLoop(b, rec)]
     /\ wit' = wit \cup {IF stored = b THEN "sameBot" ELSE "otherBot"}
  /\ UNCHANGED <<tg, nPriv, nShared, nUpd, seen, rec, heard, ever, bad>>

\* The folder goes: the bot, the position, the seen list.
Disconnect ==
  /\ Step
  /\ stored # None
  /\ stored' = None
  /\ offset' = 0
  /\ seen' = {}
  /\ rec' = rec + 1
  /\ cur' = 0
  /\ loop' = Retired(loop)
  /\ heard' = [m \in Messages |-> 0]
  /\ UNCHANGED <<tg, nPriv, nShared, nUpd, ever, bad, wit>>

\* The office stops at any step and starts again: the loops are gone, the
\* files stay.
Boot(bot) ==
  /\ cur' = IF bot = None THEN 0 ELSE 1
  /\ loop' = [l \in Slots |-> IF l = 1 /\ bot # None THEN NewLoop(bot, rec)
                              ELSE NoLoop]

Restart ==
  /\ Step
  /\ Boot(stored)
  /\ wit' = wit \cup {"restart"}
  /\ UNCHANGED <<tg, nPriv, nShared, nUpd, stored, offset, seen, rec, heard,
                 ever, bad>>

\* ... also between the two writes of a connect of another bot: the position
\* goes first, then bot.json. Bug botFirst: the other order.
RestartInConnect(b) ==
  /\ Step
  /\ stored # b
  /\ IF Bug("botFirst")
       THEN stored' = b /\ UNCHANGED offset
       ELSE offset' = 0 /\ UNCHANGED stored
  /\ Boot(stored')
  /\ wit' = wit \cup {"restartInConnect"}
  /\ UNCHANGED <<tg, nPriv, nShared, nUpd, seen, rec, heard, ever, bad>>

Next ==
  \/ Post \/ Disconnect \/ Restart
  \/ \E b \in Bots : Write(b) \/ Connect(b) \/ RestartInConnect(b)
  \/ \E l \in Slots : Poll(l) \/ Answer(l) \/ Look(l) \/ HandOver(l) \/ Finish(l)

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties.

\* Telegram forgets no message that no agent got.
NoneForgotten == "forgotten" \notin bad
\* A message reaches the agent at most once between two disconnects.
HeardOnce == \A m \in Messages : heard[m] <= 1
\* After a disconnect, the old loop hands nothing over.
NothingAfterDisconnect == "afterDisconnect" \notin bad
\* No two polls of one bot are open: Telegram would end one with a 409, and
\* the bot would stop.
OnePoll == "twoPolls" \notin bad

TypeOK ==
  /\ stored \in Bots \cup {None}
  /\ cur \in {0} \cup Slots
  /\ \A l \in Slots : loop[l].st \in {"none", "due", "open", "hand", "dead"}
  /\ cur # 0 => loop[cur].bot = stored /\ ~loop[cur].retired

\* Witnesses: a step that must be reachable. Each is violated when it fires.
W_HandOver == "handOver" \notin wit
W_OldBatch == "oldBatch" \notin wit
W_LeftToNewLoop == "leftToNewLoop" \notin wit
W_SeenSince == "seenSince" \notin wit
W_SameBot == "sameBot" \notin wit
W_Restart == "restart" \notin wit
W_RestartInConnect == "restartInConnect" \notin wit
\* The new bot is heard after a change of the bot.
W_NewBotHeard == ~("otherBot" \in wit /\ \E m \in ever : m.to = "B")
=============================================================================
