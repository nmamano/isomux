----------------------------- MODULE TokenRelay -----------------------------
(***************************************************************************)
(* An agent below Standard and one API token of its manager: the relay     *)
(* between two offices (task 4e85b97d). It copies token.write of           *)
(* server/policy/rules/inbox.cedar and, of server/api-tokens.ts,           *)
(* sendApiTokenMessage, enqueueApiTokenInboxMessage and the lock around    *)
(* them. ApiTokens.tla writes to an inbox as an agent at Standard. See     *)
(* formal/api-tokens/README.md.                                            *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

\* BEGIN CONFORMANCE
\* apiTokenInboxSenderOf for a live token: <<the agent's stop, the token's
\* room limit ("none", or whether the agent's room is "in" or "out" of it),
\* whether the token's member manages the agent, whether that member can
\* access the agent's room, whether the token wrote to the agent, outcome>>.
\* "limited": the write passes, and its entry carries the limited mark.
WRITE_DECISION == {
  <<"chat", "none", "same", "yes", "yes", "refused">>,
  <<"chat", "none", "same", "yes", "no", "refused">>,
  <<"chat", "none", "same", "no", "yes", "refused">>,
  <<"chat", "none", "same", "no", "no", "refused">>,
  <<"chat", "none", "other", "yes", "yes", "refused">>,
  <<"chat", "none", "other", "yes", "no", "refused">>,
  <<"chat", "none", "other", "no", "yes", "refused">>,
  <<"chat", "none", "other", "no", "no", "refused">>,
  <<"chat", "in", "same", "yes", "yes", "refused">>,
  <<"chat", "in", "same", "yes", "no", "refused">>,
  <<"chat", "in", "same", "no", "yes", "refused">>,
  <<"chat", "in", "same", "no", "no", "refused">>,
  <<"chat", "in", "other", "yes", "yes", "refused">>,
  <<"chat", "in", "other", "yes", "no", "refused">>,
  <<"chat", "in", "other", "no", "yes", "refused">>,
  <<"chat", "in", "other", "no", "no", "refused">>,
  <<"chat", "out", "same", "yes", "yes", "refused">>,
  <<"chat", "out", "same", "yes", "no", "refused">>,
  <<"chat", "out", "same", "no", "yes", "refused">>,
  <<"chat", "out", "same", "no", "no", "refused">>,
  <<"chat", "out", "other", "yes", "yes", "refused">>,
  <<"chat", "out", "other", "yes", "no", "refused">>,
  <<"chat", "out", "other", "no", "yes", "refused">>,
  <<"chat", "out", "other", "no", "no", "refused">>,
  <<"office", "none", "same", "yes", "yes", "limited">>,
  <<"office", "none", "same", "yes", "no", "refused">>,
  <<"office", "none", "same", "no", "yes", "refused">>,
  <<"office", "none", "same", "no", "no", "refused">>,
  <<"office", "none", "other", "yes", "yes", "refused">>,
  <<"office", "none", "other", "yes", "no", "refused">>,
  <<"office", "none", "other", "no", "yes", "refused">>,
  <<"office", "none", "other", "no", "no", "refused">>,
  <<"office", "in", "same", "yes", "yes", "limited">>,
  <<"office", "in", "same", "yes", "no", "limited">>,
  <<"office", "in", "same", "no", "yes", "refused">>,
  <<"office", "in", "same", "no", "no", "refused">>,
  <<"office", "in", "other", "yes", "yes", "refused">>,
  <<"office", "in", "other", "yes", "no", "refused">>,
  <<"office", "in", "other", "no", "yes", "refused">>,
  <<"office", "in", "other", "no", "no", "refused">>,
  <<"office", "out", "same", "yes", "yes", "refused">>,
  <<"office", "out", "same", "yes", "no", "refused">>,
  <<"office", "out", "same", "no", "yes", "refused">>,
  <<"office", "out", "same", "no", "no", "refused">>,
  <<"office", "out", "other", "yes", "yes", "refused">>,
  <<"office", "out", "other", "yes", "no", "refused">>,
  <<"office", "out", "other", "no", "yes", "refused">>,
  <<"office", "out", "other", "no", "no", "refused">>,
  <<"folder", "none", "same", "yes", "yes", "limited">>,
  <<"folder", "none", "same", "yes", "no", "refused">>,
  <<"folder", "none", "same", "no", "yes", "refused">>,
  <<"folder", "none", "same", "no", "no", "refused">>,
  <<"folder", "none", "other", "yes", "yes", "refused">>,
  <<"folder", "none", "other", "yes", "no", "refused">>,
  <<"folder", "none", "other", "no", "yes", "refused">>,
  <<"folder", "none", "other", "no", "no", "refused">>,
  <<"folder", "in", "same", "yes", "yes", "limited">>,
  <<"folder", "in", "same", "yes", "no", "limited">>,
  <<"folder", "in", "same", "no", "yes", "refused">>,
  <<"folder", "in", "same", "no", "no", "refused">>,
  <<"folder", "in", "other", "yes", "yes", "refused">>,
  <<"folder", "in", "other", "yes", "no", "refused">>,
  <<"folder", "in", "other", "no", "yes", "refused">>,
  <<"folder", "in", "other", "no", "no", "refused">>,
  <<"folder", "out", "same", "yes", "yes", "refused">>,
  <<"folder", "out", "same", "yes", "no", "refused">>,
  <<"folder", "out", "same", "no", "yes", "refused">>,
  <<"folder", "out", "same", "no", "no", "refused">>,
  <<"folder", "out", "other", "yes", "yes", "refused">>,
  <<"folder", "out", "other", "yes", "no", "refused">>,
  <<"folder", "out", "other", "no", "yes", "refused">>,
  <<"folder", "out", "other", "no", "no", "refused">>,
  <<"web", "none", "same", "yes", "yes", "limited">>,
  <<"web", "none", "same", "yes", "no", "refused">>,
  <<"web", "none", "same", "no", "yes", "refused">>,
  <<"web", "none", "same", "no", "no", "refused">>,
  <<"web", "none", "other", "yes", "yes", "refused">>,
  <<"web", "none", "other", "yes", "no", "refused">>,
  <<"web", "none", "other", "no", "yes", "refused">>,
  <<"web", "none", "other", "no", "no", "refused">>,
  <<"web", "in", "same", "yes", "yes", "limited">>,
  <<"web", "in", "same", "yes", "no", "limited">>,
  <<"web", "in", "same", "no", "yes", "refused">>,
  <<"web", "in", "same", "no", "no", "refused">>,
  <<"web", "in", "other", "yes", "yes", "refused">>,
  <<"web", "in", "other", "yes", "no", "refused">>,
  <<"web", "in", "other", "no", "yes", "refused">>,
  <<"web", "in", "other", "no", "no", "refused">>,
  <<"web", "out", "same", "yes", "yes", "refused">>,
  <<"web", "out", "same", "yes", "no", "refused">>,
  <<"web", "out", "same", "no", "yes", "refused">>,
  <<"web", "out", "same", "no", "no", "refused">>,
  <<"web", "out", "other", "yes", "yes", "refused">>,
  <<"web", "out", "other", "yes", "no", "refused">>,
  <<"web", "out", "other", "no", "yes", "refused">>,
  <<"web", "out", "other", "no", "no", "refused">>,
  <<"standard", "none", "same", "yes", "yes", "plain">>,
  <<"standard", "none", "same", "yes", "no", "plain">>,
  <<"standard", "none", "same", "no", "yes", "refused">>,
  <<"standard", "none", "same", "no", "no", "refused">>,
  <<"standard", "none", "other", "yes", "yes", "refused">>,
  <<"standard", "none", "other", "yes", "no", "refused">>,
  <<"standard", "none", "other", "no", "yes", "refused">>,
  <<"standard", "none", "other", "no", "no", "refused">>,
  <<"standard", "in", "same", "yes", "yes", "plain">>,
  <<"standard", "in", "same", "yes", "no", "plain">>,
  <<"standard", "in", "same", "no", "yes", "refused">>,
  <<"standard", "in", "same", "no", "no", "refused">>,
  <<"standard", "in", "other", "yes", "yes", "refused">>,
  <<"standard", "in", "other", "yes", "no", "refused">>,
  <<"standard", "in", "other", "no", "yes", "refused">>,
  <<"standard", "in", "other", "no", "no", "refused">>,
  <<"standard", "out", "same", "yes", "yes", "refused">>,
  <<"standard", "out", "same", "yes", "no", "refused">>,
  <<"standard", "out", "same", "no", "yes", "refused">>,
  <<"standard", "out", "same", "no", "no", "refused">>,
  <<"standard", "out", "other", "yes", "yes", "refused">>,
  <<"standard", "out", "other", "yes", "no", "refused">>,
  <<"standard", "out", "other", "no", "yes", "refused">>,
  <<"standard", "out", "other", "no", "no", "refused">>,
  <<"privileged", "none", "same", "yes", "yes", "plain">>,
  <<"privileged", "none", "same", "yes", "no", "plain">>,
  <<"privileged", "none", "same", "no", "yes", "refused">>,
  <<"privileged", "none", "same", "no", "no", "refused">>,
  <<"privileged", "none", "other", "yes", "yes", "refused">>,
  <<"privileged", "none", "other", "yes", "no", "refused">>,
  <<"privileged", "none", "other", "no", "yes", "refused">>,
  <<"privileged", "none", "other", "no", "no", "refused">>,
  <<"privileged", "in", "same", "yes", "yes", "plain">>,
  <<"privileged", "in", "same", "yes", "no", "plain">>,
  <<"privileged", "in", "same", "no", "yes", "refused">>,
  <<"privileged", "in", "same", "no", "no", "refused">>,
  <<"privileged", "in", "other", "yes", "yes", "refused">>,
  <<"privileged", "in", "other", "yes", "no", "refused">>,
  <<"privileged", "in", "other", "no", "yes", "refused">>,
  <<"privileged", "in", "other", "no", "no", "refused">>,
  <<"privileged", "out", "same", "yes", "yes", "refused">>,
  <<"privileged", "out", "same", "yes", "no", "refused">>,
  <<"privileged", "out", "same", "no", "yes", "refused">>,
  <<"privileged", "out", "same", "no", "no", "refused">>,
  <<"privileged", "out", "other", "yes", "yes", "refused">>,
  <<"privileged", "out", "other", "yes", "no", "refused">>,
  <<"privileged", "out", "other", "no", "yes", "refused">>,
  <<"privileged", "out", "other", "no", "no", "refused">>
}
\* END CONFORMANCE

CONSTANTS
    Bugs,        \* defects put back (README "Mutants")
    RoomToken,   \* TRUE: the token is limited to room r1
    NSend,       \* sends of the token
    NIn,         \* writes of the agent
    MaxSteps     \* office changes per behaviour

Bug(b) == b \in Bugs
Rooms == {"r1", "r2"}
Levels == {"chat", "office", "standard"}
Below(l) == l \in {"chat", "office"}
Sends == 1..NSend
Posts == 1..NIn
YN(b) == IF b THEN "yes" ELSE "no"

Key(x) == <<x[1], x[2], x[3], x[4], x[5]>>
WriteFn == [k \in {Key(x) : x \in WRITE_DECISION} |->
              (CHOOSE x \in WRITE_DECISION : Key(x) = k)[6]]
ASSUME Cardinality(DOMAIN WriteFn) = Cardinality(WRITE_DECISION)

VARIABLES
    agent,     \* [level, room, mine]; mine: the token's member manages it
    access,    \* rooms the token's member can access
    live,      \* the token is minted, not expired, not revoked
    heard,     \* the agent wrote to the token (repliedAgentIds)
    wrote,     \* the token wrote to the agent (wroteToAgentIds)
    got,       \* history: a message of the token reached the agent
    q,         \* the token store's lock: jobs in order, the head holds it
    snd,       \* send -> "idle" | "queued" | "held" | "done"
    post,      \* write -> [st, level]; level: the stop at the precondition
    evs,       \* what happened, with what held at that step
    seen,      \* branch tags (witnesses)
    steps

vars == <<agent, access, live, heard, wrote, got, q, snd, post, evs, seen, steps>>

Lim(room) == IF RoomToken THEN (IF room = "r1" THEN "in" ELSE "out") ELSE "none"

\* The answer of the rule now, with `l` as the agent's stop and `w` as the
\* wrote fact. Bug "noStopRule": a stop below Standard writes as Standard.
Ans(l, w) ==
  IF ~live THEN "refused"
  ELSE LET at(x) == WriteFn[<<x, Lim(agent.room), IF agent.mine THEN "same" ELSE "other",
                              YN(agent.room \in access), YN(w)>>]
       IN IF Bug("noStopRule") /\ at("standard") = "plain" /\ l = "office"
          THEN "limited" ELSE at(l)
Allowed(ans) == ans # "refused"

Init ==
  /\ agent = [level |-> "office", room |-> "r1", mine |-> TRUE]
  /\ access = Rooms
  /\ live = TRUE
  /\ heard = FALSE /\ wrote = FALSE /\ got = FALSE
  /\ q = <<>>
  /\ snd = [k \in Sends |-> "idle"]
  /\ post = [i \in Posts |-> [st |-> "idle", level |-> "none"]]
  /\ evs = {} /\ seen = {} /\ steps = 0

\* ---------------------------------------------------------------------------
\* Office changes.

Office == steps < MaxSteps /\ steps' = steps + 1
Quiet == UNCHANGED <<heard, wrote, got, snd, post, evs, seen>>

SetLevel(l) ==
  /\ Office /\ agent.level # l
  /\ agent' = [agent EXCEPT !.level = l]
  /\ UNCHANGED <<access, live, q>> /\ Quiet
Move(r) ==
  /\ Office /\ agent.room # r
  /\ agent' = [agent EXCEPT !.room = r]
  /\ UNCHANGED <<access, live, q>> /\ Quiet
SetManager ==
  /\ Office /\ agent' = [agent EXCEPT !.mine = ~@]
  /\ UNCHANGED <<access, live, q>> /\ Quiet
SetAccess(r) ==
  /\ Office
  /\ access' = IF r \in access THEN access \ {r} ELSE access \cup {r}
  /\ UNCHANGED <<agent, live, q>> /\ Quiet
Expire ==
  /\ Office /\ live /\ live' = FALSE
  /\ UNCHANGED <<agent, access, q>> /\ Quiet
\* A revoke waits for the lock.
RevokeAsk ==
  /\ Office /\ live /\ ~\E n \in 1..Len(q) : q[n] = <<"revoke", 0>>
  /\ q' = Append(q, <<"revoke", 0>>)
  /\ UNCHANGED <<agent, access, live>> /\ Quiet
Head1(j) == Len(q) > 0 /\ q[1] = j
RevokeRun ==
  /\ Head1(<<"revoke", 0>>) /\ q' = Tail(q)
  /\ live' = FALSE
  /\ UNCHANGED <<agent, access, steps>> /\ Quiet

\* ---------------------------------------------------------------------------
\* A send of the token. It fits an agent at chat, and one at office only when
\* the token has no limits (RoomToken = FALSE: a full token); else it is a
\* reply (fit.cedar). The agent has the text at SendRun; the entry and the
\* wrote fact come after the await, still inside the lock.
MaySend ==
  /\ agent.room \in access /\ Lim(agent.room) # "out"
  /\ ~RoomToken \/ agent.level = "chat" \/ heard

SendAsk(k) ==
  /\ snd[k] = "idle" /\ live /\ MaySend
  /\ snd' = [snd EXCEPT ![k] = "queued"]
  /\ q' = Append(q, <<"send", k>>)
  \* Bug "wroteAtAsk": recorded before the send is accepted.
  /\ wrote' = (wrote \/ Bug("wroteAtAsk"))
  /\ UNCHANGED <<agent, access, live, heard, got, post, evs, seen, steps>>

Ev(kind, ans, old) ==
  [kind |-> kind, live |-> live, level |-> agent.level, mine |-> agent.mine,
   lim |-> Lim(agent.room), reach |-> agent.room \in access, got |-> got,
   mark |-> ans, oldLevel |-> old, late |-> FALSE]

SendRun(k) ==
  /\ snd[k] = "queued" /\ Head1(<<"send", k>>)
  /\ IF (live \/ Bug("noSendLiveCheck")) /\ MaySend
     THEN /\ snd' = [snd EXCEPT ![k] = "held"]
          /\ got' = TRUE
          /\ evs' = evs \cup {Ev("send", "none", "none")}
          /\ UNCHANGED <<q, seen>>
     ELSE /\ snd' = [snd EXCEPT ![k] = "done"]
          /\ q' = Tail(q)
          /\ seen' = seen \cup {"sendRefused"}
          /\ UNCHANGED <<got, evs>>
  /\ UNCHANGED <<agent, access, live, heard, wrote, post, steps>>

SendCommit(k) ==
  /\ snd[k] = "held" /\ Head1(<<"send", k>>)
  /\ snd' = [snd EXCEPT ![k] = "done"]
  /\ q' = Tail(q)
  /\ wrote' = TRUE
  /\ seen' = IF heard THEN seen \cup {"tokenReplied"} ELSE seen
  /\ UNCHANGED <<agent, access, live, heard, got, post, evs, steps>>

\* ---------------------------------------------------------------------------
\* A write of the agent. The precondition apiTokenInboxTargetAvailable reads
\* the rule after the token store work that is queued now
\* (afterQueuedTokenWork), then the write waits for the lock and reads it
\* again. The agent answers a message it has, or writes first.
\* Bug "preNoWait": the precondition reads the rule at once.
PostAsk(i) ==
  /\ post[i].st = "idle"
  /\ post' = [post EXCEPT ![i].st = "asked"]
  /\ q' = IF Bug("preNoWait") THEN q ELSE Append(q, <<"pre", i>>)
  /\ UNCHANGED <<agent, access, live, heard, wrote, got, snd, evs, seen, steps>>

PostPre(i) ==
  LET ans == Ans(agent.level, wrote)
      rest == IF Bug("preNoWait") THEN q ELSE Tail(q)
  IN /\ post[i].st = "asked"
     /\ Bug("preNoWait") \/ Head1(<<"pre", i>>)
     /\ IF Allowed(ans)
        THEN /\ post' = [post EXCEPT ![i] = [st |-> "queued", level |-> agent.level]]
             /\ q' = Append(rest, <<"post", i>>)
             /\ UNCHANGED <<evs, seen>>
        ELSE /\ post' = [post EXCEPT ![i].st = "done"]
             /\ q' = rest
             \* late: refused only because the send that the agent answers
             \* is not recorded yet.
             /\ evs' = evs \cup {[Ev("refused", ans, "none") EXCEPT
                                    !.late = got /\ Allowed(Ans(agent.level, TRUE))]}
             /\ seen' = seen \cup {"preRefused"}
     /\ UNCHANGED <<agent, access, live, heard, wrote, got, snd, steps>>

\* Bug "stopBeforeLock": the write uses the stop that the precondition read.
PostRun(i) ==
  LET l == IF Bug("stopBeforeLock") THEN post[i].level ELSE agent.level
      raw == Ans(l, wrote)
      ans == IF raw = "refused" /\ Bug("noLiveInLock") /\ ~live THEN "limited"
             ELSE IF raw = "limited" /\ Bug("noMark") THEN "plain" ELSE raw
  IN /\ post[i].st = "queued" /\ Head1(<<"post", i>>)
     /\ q' = Tail(q)
     /\ post' = [post EXCEPT ![i].st = "done"]
     /\ IF Allowed(ans)
        THEN /\ evs' = evs \cup {Ev("entry", ans, post[i].level)}
             /\ heard' = TRUE
             /\ UNCHANGED seen
        ELSE /\ seen' = seen \cup {"lockRefused"}
             /\ UNCHANGED <<evs, heard>>
     /\ UNCHANGED <<agent, access, live, wrote, got, snd, steps>>

Next ==
  \/ \E l \in Levels : SetLevel(l)
  \/ \E r \in Rooms : Move(r) \/ SetAccess(r)
  \/ SetManager \/ Expire \/ RevokeAsk \/ RevokeRun
  \/ \E k \in Sends : SendAsk(k) \/ SendRun(k) \/ SendCommit(k)
  \/ \E i \in Posts : PostAsk(i) \/ PostPre(i) \/ PostRun(i)

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
Entries == {e \in evs : e.kind = "entry"}

\* An agent below Standard writes to the token only when a message of the
\* token reached it before, or when the token is limited to rooms and the
\* agent is in one of them. An agent at chat never writes.
RelayRule ==
  \A e \in Entries :
    Below(e.level) => e.level = "office" /\ (e.got \/ e.lim = "in")

\* Each entry goes to a token of the agent's manager, from a room of the
\* token and of its member.
ToOwnToken ==
  \A e \in Entries : e.mine /\ e.reach /\ e.lim # "out"

\* The entry of an agent below Standard carries the limited mark, and no
\* other does.
MarkHonest == \A e \in Entries : (e.mark = "limited") <=> Below(e.level)

\* The end of the token ends both directions.
EndsBoth == \A e \in evs : e.kind \in {"send", "entry"} => e.live

\* An agent that has a message of the token is not refused because the office
\* did not record that message yet.
NoLostReply == \A e \in evs : ~e.late

W_Reply == ~\E e \in Entries : e.level = "office" /\ e.got
W_FirstWrite == ~\E e \in Entries : e.level = "office" /\ ~e.got
W_StandardWrite == ~\E e \in Entries : e.level = "standard" /\ ~e.got
W_TokenReplied == "tokenReplied" \notin seen
W_PreRefused == "preRefused" \notin seen
W_LockRefused == "lockRefused" \notin seen
W_SendRefused == "sendRefused" \notin seen
=============================================================================
