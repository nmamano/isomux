------------------------------ MODULE TokenLog ------------------------------
(***************************************************************************)
(* The two files of one API token with limits (server/api-tokens.ts): its  *)
(* log (token-logs/<id>.jsonl) and its record in api-tokens.json, which    *)
(* keeps the sequence counter, the agents the token may answer and the     *)
(* agents it wrote to. A write of either can fail, the caller tries again  *)
(* after an error, and the office can restart. See                         *)
(* formal/api-tokens/README.md.                                            *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

\* BEGIN CONFORMANCE
\* One call on a new token with limits, by what fails in it. "save": the
\* write of api-tokens.json; "append": the write of the log; "full": both;
\* "unreadable": the log cannot be read.
\* <<operation, fault, answer, arrivals, heardNow, heardAfterRestart,
\* wroteNow, wroteAfterRestart>>
\* arrivals: how often the message reached its receiver (inbox: the log and
\* the client's socket; send: the agent). heardNow: the token may answer the
\* agent; heardAfterRestart: the same after a load of the files that the
\* fault left. wroteNow and wroteAfterRestart: the office knows that the
\* token wrote to the agent, so an agent below Standard may answer it.
TOKEN_LOG_OUTCOMES == {
  <<"inbox", "none", "ok", 1, "yes", "yes", "no", "no">>,
  <<"inbox", "save", "ok", 1, "yes", "yes", "no", "no">>,
  <<"inbox", "append", "error", 0, "no", "no", "no", "no">>,
  <<"inbox", "full", "error", 0, "no", "no", "no", "no">>,
  <<"inbox", "unreadable", "error", 0, "no", "no", "no", "no">>,
  <<"send", "none", "ok", 1, "no", "no", "yes", "yes">>,
  <<"send", "save", "ok", 1, "no", "no", "yes", "yes">>,
  <<"send", "append", "ok", 1, "no", "no", "yes", "no">>,
  <<"send", "full", "ok", 1, "no", "no", "yes", "no">>,
  <<"send", "unreadable", "error", 0, "no", "no", "no", "no">>
}
\* END CONFORMANCE

CONSTANTS
    Bugs,          \* defects put back (README "Mutants")
    MaxFaults,     \* calls and boot saves that fail, per behaviour
    MaxTries,      \* calls per message
    MaxRestarts

Bug(b) == b \in Bugs
Faults == {"none", "save", "append", "full", "unreadable"}

\* Agent a1 writes in1, the token sends out, agent a2 writes in2.
Msgs == {"in1", "in2", "out"}
Agents == {"a1", "a2"}
OpOf(m) == IF m = "out" THEN "send" ELSE "inbox"
Writer(m) == IF m = "in1" THEN "a1" ELSE "a2"

Max(a, b) == IF a > b THEN a ELSE b

\* The line is in the log.
Lands(f) == f \in {"none", "save"}

\* What the caller gets. commitEntry logs a failed save; a failed append of
\* an inbox message is an error, because nothing arrived; after the agent
\* accepted a send, no log error reaches the client.
Answer(op, f) ==
  IF f = "none" THEN "ok"
  ELSE IF f = "save" THEN (IF Bug("saveFailThrows") THEN "error" ELSE "ok")
  ELSE IF f = "unreadable" \/ op = "inbox" THEN "error"
  ELSE IF Bug("appendFailThrowsAfterSend") THEN "error" ELSE "ok"

\* sendApiTokenMessage reads the log before the send.
Arrivals(op, f) ==
  IF op = "inbox" THEN (IF Lands(f) THEN 1 ELSE 0)
  ELSE IF f = "unreadable" /\ ~Bug("noLogCheckBeforeSend") THEN 0 ELSE 1

YN(b) == IF b THEN "yes" ELSE "no"
ASSUME Bugs = {} =>
  TOKEN_LOG_OUTCOMES =
    {<<op, f, Answer(op, f), Arrivals(op, f),
       YN(op = "inbox" /\ Lands(f)), YN(op = "inbox" /\ Lands(f)),
       YN(op = "send" /\ Arrivals(op, f) = 1), YN(op = "send" /\ Lands(f))>> :
       op \in {"inbox", "send"}, f \in Faults}

VARIABLES
    log,       \* the lines of the log: [m, n], n the sequence
    mem,       \* the record in memory: [n (lastSequence), heard, wrote];
               \* wrote: the token wrote to a1 (wroteToAgentIds)
    disk,      \* the record in api-tokens.json
    last,      \* message -> "none" | "ok" | "error": the last answer
    tries,     \* message -> calls so far
    arrived,   \* message -> how often it reached its receiver
    cursor,    \* the sequence the send's answer gave, 0 before it
    top,       \* the greatest sequence a line ever had
    reused,    \* a line got a sequence that a line had before
    sendLine,  \* the send's line reached the log
    missed,    \* a line came after the send's answer, at or under its cursor
    faults,
    restarts,
    seen       \* branch tags (witnesses)

vars == <<log, mem, disk, last, tries, arrived, cursor, top, reused, sendLine,
          missed,
          faults, restarts, seen>>

TailOf(l) == IF Len(l) = 0 THEN 0 ELSE l[Len(l)].n
LogTail == IF Bug("noTailRepair") THEN 0 ELSE TailOf(log)
WritersIn(l) == {Writer(l[i].m) : i \in {i \in 1..Len(l) : l[i].m # "out"}}

SendIn(l) == \E i \in 1..Len(l) : l[i].m = "out"

Init ==
  /\ log = <<>>
  /\ mem = [n |-> 0, heard |-> {}, wrote |-> FALSE]
  /\ disk = [n |-> 0, heard |-> {}, wrote |-> FALSE]
  /\ last = [m \in Msgs |-> "none"]
  /\ tries = [m \in Msgs |-> 0]
  /\ arrived = [m \in Msgs |-> 0]
  /\ cursor = 0
  /\ top = 0
  /\ reused = FALSE
  /\ sendLine = FALSE
  /\ missed = FALSE
  /\ faults = 0
  /\ restarts = 0
  /\ seen = {}

Fault(f) ==
  /\ f = "none" \/ faults < MaxFaults
  /\ faults' = IF f = "none" THEN faults ELSE faults + 1

\* One call of message m, in the token store's lock (one step). The caller
\* tries again only after an error.
Call(m, f) ==
  LET op == OpOf(m)
      base == Max(mem.n, LogTail)       \* refreshLog
      n == base + 1
      ans == Answer(op, f)
      reserve == op = "send" /\ f \in {"append", "full"}
                 /\ Bug("reserveOnAppendFail")
      hears == op = "inbox"
               /\ \/ f = "none"
                  \/ f = "save" /\ ~Bug("heardUndoneOnSaveFail")
                  \/ f \in {"append", "full"} /\ Bug("heardOnFailedAppend")
      next == [n |-> IF f = "unreadable" THEN mem.n
                     ELSE IF Lands(f) \/ reserve THEN n ELSE base,
               heard |-> IF hears THEN mem.heard \cup {Writer(m)}
                         ELSE mem.heard,
               \* Recorded when the agent accepted the send, before the line
               \* is written: also when no line reaches the log.
               wrote |-> \/ mem.wrote
                         \/ op = "send" /\ ~Bug("noWroteRecord")
                            /\ \/ Arrivals(op, f) = 1
                                  /\ (f = "none" \/ ~Bug("wroteUndoneOnFail"))
                               \/ Bug("wroteBeforeSend")]
  IN /\ last[m] # "ok" /\ tries[m] < MaxTries
     /\ Fault(f)
     /\ tries' = [tries EXCEPT ![m] = @ + 1]
     /\ last' = [last EXCEPT ![m] = ans]
     /\ arrived' = [arrived EXCEPT ![m] = @ + Arrivals(op, f)]
     /\ log' = IF Lands(f) THEN Append(log, [m |-> m, n |-> n]) ELSE log
     /\ mem' = next
     /\ disk' = IF f = "none" \/ (reserve /\ f = "append") THEN next ELSE disk
     \* With no line, the answer carries the end of the log.
     /\ cursor' = IF op = "send" /\ ans = "ok" THEN next.n ELSE cursor
     /\ top' = IF Lands(f) THEN Max(top, n) ELSE top
     /\ reused' = (reused \/ (Lands(f) /\ n <= top))
     /\ sendLine' = (sendLine \/ (op = "send" /\ Lands(f)))
     /\ missed' = (missed \/ (Lands(f) /\ last["out"] = "ok" /\ n <= cursor))
     /\ seen' = seen
          \cup (IF f = "save" /\ op = "inbox" /\ hears THEN {"saveFailed"} ELSE {})
          \cup (IF op = "send" /\ ans = "ok" /\ ~Lands(f) THEN {"sendNoLine"} ELSE {})
          \cup (IF op = "send" /\ f = "unreadable" THEN {"sendUnreadable"} ELSE {})
          \cup (IF last[m] = "error" /\ ans = "ok" THEN {"retryOk"} ELSE {})
          \cup (IF Lands(f) /\ last["out"] = "ok" /\ restarts > 0
                THEN {"entryAfterSend"} ELSE {})
     /\ UNCHANGED restarts

\* Any later save writes the whole record (last-used times, another token).
LaterSave ==
  /\ disk # mem
  /\ disk' = mem
  /\ UNCHANGED <<log, mem, last, tries, arrived, cursor, top, reused, sendLine, missed,
                 faults, restarts, seen>>

\* The owner prunes the log file. It takes a log with no write for days, so
\* a save has followed its last line.
Prune ==
  /\ Len(log) > 0 /\ disk = mem
  /\ log' = <<>>
  /\ seen' = seen \cup {"pruned"}
  /\ UNCHANGED <<mem, disk, last, tries, arrived, cursor, top, reused, sendLine, missed,
                 faults, restarts>>

\* ensureLoaded: the counter is the greater of the record's and the log's;
\* the agents that wrote are the record's and the log's together. A change
\* is saved, and that save can fail.
Restart ==
  LET loaded == [n |-> IF Bug("counterFromLogOnly") THEN TailOf(log)
                       ELSE Max(disk.n, LogTail),
                 heard |-> IF Bug("noHeardRepair") THEN disk.heard
                           ELSE IF Bug("heardFromLogOnly") THEN WritersIn(log)
                           ELSE disk.heard \cup WritersIn(log),
                 wrote |-> IF Bug("noWroteRepair") THEN disk.wrote
                           ELSE IF Bug("wroteFromLogOnly") THEN SendIn(log)
                           ELSE disk.wrote \/ SendIn(log)]
  IN /\ restarts < MaxRestarts
     /\ restarts' = restarts + 1
     /\ mem' = loaded
     /\ \/ disk' = loaded /\ UNCHANGED faults
        \/ loaded # disk /\ Fault("save") /\ UNCHANGED disk
     /\ seen' = seen
          \cup (IF loaded.heard # disk.heard THEN {"heardRepaired"} ELSE {})
          \cup (IF loaded.wrote # disk.wrote THEN {"wroteRepaired"} ELSE {})
          \cup (IF loaded.n # disk.n THEN {"counterRepaired"} ELSE {})
     /\ UNCHANGED <<log, last, tries, arrived, cursor, top, reused, sendLine, missed>>

Next ==
  \/ \E m \in Msgs, f \in Faults : Call(m, f)
  \/ LaterSave \/ Prune \/ Restart

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ mem.n \in Nat /\ mem.heard \subseteq Agents /\ mem.wrote \in BOOLEAN
  /\ disk.n \in Nat /\ disk.heard \subseteq Agents
  /\ last \in [Msgs -> {"none", "ok", "error"}]
  /\ tries \in [Msgs -> 0..MaxTries]
  /\ faults \in 0..MaxFaults
  /\ restarts \in 0..MaxRestarts

\* A caller that tries again after an error never delivers twice.
ArrivesOnce == \A m \in Msgs : arrived[m] <= 1

\* The token may answer each agent whose message arrived, also after a
\* restart and after a prune.
HeardFollowsEntry ==
  \A m \in {"in1", "in2"} : arrived[m] > 0 => Writer(m) \in mem.heard

\* No other agent: a message that did not arrive gives no right.
HeardOnlyFromEntry ==
  \A a \in mem.heard \cup disk.heard :
    \E m \in {"in1", "in2"} : Writer(m) = a /\ arrived[m] > 0

\* The office knows that the token wrote to the agent once the agent has the
\* message: always before a restart, and after one when the send's line
\* reached the log. A send with no line loses the right at a restart, unless
\* a later save kept it: the token then writes again.
WroteFollowsSend ==
  (arrived["out"] > 0 /\ (restarts = 0 \/ sendLine)) => mem.wrote

\* A send that did not reach the agent gives no right.
WroteOnlyFromSend == (mem.wrote \/ disk.wrote) => arrived["out"] > 0

\* No sequence is given twice, and the log's sequences rise.
SequencesRise ==
  /\ ~reused
  /\ \A i, j \in 1..Len(log) : i < j => log[i].n < log[j].n

\* A client that reads after the sequence its send answered gets every line
\* that comes after that answer.
CursorSafe == ~missed

W_SaveFailed == "saveFailed" \notin seen
W_SendNoLine == "sendNoLine" \notin seen
W_SendUnreadable == "sendUnreadable" \notin seen
W_RetryOk == "retryOk" \notin seen
W_EntryAfterSend == "entryAfterSend" \notin seen
W_Pruned == "pruned" \notin seen
W_HeardRepaired == "heardRepaired" \notin seen
W_WroteRepaired == "wroteRepaired" \notin seen
W_WroteLost == ~(arrived["out"] > 0 /\ ~mem.wrote)
W_CounterRepaired == "counterRepaired" \notin seen
=============================================================================
