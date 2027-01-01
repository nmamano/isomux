------------------------------ MODULE RetryOnce ------------------------------
(***************************************************************************)
(* The OpenCode retry-once rule (task 824be3df, GitHub #87): when the      *)
(* shared OpenCode server is lost under a turn that did nothing yet, the   *)
(* transport sends the turn's prompt once more, to the replacement.        *)
(* formal/opencode-retry/README.md says what the model holds and proves.   *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

(***************************************************************************)
(* Conformance block: code constants the spec copies. conformance.test.ts  *)
(* compares each one with the code.                                         *)
(***************************************************************************)
\* BEGIN CONFORMANCE
\* server/backends/opencode/transport-turn-frames.ts RUN_START_FRAMES: the
\* frames of a turn's session before its run does anything. Any other frame is
\* an effect.
RUN_START_FRAMES ==
    {"session.inbox.enqueued", "session.execution.started",
     "session.instructions.updated", "session.model.selected"}
\* END CONFORMANCE

(***************************************************************************)
(* Parameters. MC.tla and the .cfg files give them values.                 *)
(***************************************************************************)
CONSTANTS
    ClientId,          \* the transport picks the prompt's input id itself,
                       \* as the code does (task 864e01b1); FALSE: the id
                       \* comes from the prompt's answer, as before
    KillBeforeReplace, \* A2: the lost server has exited before its
                       \* replacement answers a request
    DeliverPersisted,  \* A5: the run's user message is in the history
                       \* before the run acts
    SlowVerdict,       \* a missed deadline can mark a server that still runs
    InitHistories      \* the session's history before the turn

None == "none"
NoMark == [s |-> None, after |-> FALSE]
Servers == {"s1", "s2"}
\* The prompt text of the turn goes out as input i1, and as i2 on its retry.
Input(a) == IF a = 1 THEN "i1" ELSE "i2"
TurnInputs == {"i1", "i2"}

\* The frames of a run, one per kind the model tells apart. EnqueuedFrame
\* stands for every frame of RUN_START_FRAMES; the transport reads any frame
\* outside that set as an effect (TurnFrames.read).
EnqueuedFrame == "session.inbox.enqueued"
DeliveredFrame == "session.inbox.delivered"
ActedFrame == "session.tool.called"
DoneFrame == "session.execution.succeeded"
InterruptedFrame == "session.execution.interrupted"
Frames == {EnqueuedFrame, DeliveredFrame, ActedFrame, DoneFrame,
           InterruptedFrame}
ASSUME EnqueuedFrame \in RUN_START_FRAMES
ASSUME (Frames \ {EnqueuedFrame}) \cap RUN_START_FRAMES = {}

VARIABLES
    \* The database: it outlives every server (A1).
    rows,      \* pending inbox rows of the session (input ids)
    hist,      \* the session's history: <<[k |-> "user"|"asst", of |-> id]>>
    acts,      \* runs that acted on the turn's text (a tool, a reply)
    took1,     \* a run took i1 from the inbox
    \* The servers.
    srv,       \* "off", "up", "frozen" (answers nothing), "dead"
    req,       \* a prompt request on its way to the server, or None
    run,       \* the server's run: "idle", "sched", "took", "delivered",
               \* "acted", "done", "intr"
    took,      \* the inputs the server's run took from the inbox
    intr,      \* an interrupt request reached the server
    outbox,    \* frames the server wrote and has not emitted yet
    \* The transport (send, runAttempt, retry, fail, abort).
    att,       \* 1, or 2 for the retry
    phase,     \* "pre", "stream", "retryWait", "checking", "cancel", "done"
    on,        \* the server the attempt runs on
    promptOut, \* the attempt's prompt request went out
    inputId,   \* the input id the transport knows for the attempt, or None
    effect,    \* turnEffect
    abortReq,  \* abortRequested: the member stopped the turn
    stopPhase, \* the phase the stop came in, or None
    steered,   \* a steer went into the turn
    otherTurn, \* another agent's turn runs on s1
    mark,      \* the supervisor's unresponsive mark: [s, after]
    lost,      \* the lost first attempt: [kind, promptOut, input]
    outcome,   \* "none", "ok", "failed", "interrupted"
    why,       \* a failure's cause: "effect", "taken", "lost2"
    completions \* turn_completed events the transport emitted

srvVars == <<srv, req, run, took, intr, outbox>>
dbVars == <<rows, hist, acts, took1>>
tVars == <<att, phase, on, promptOut, inputId, effect, abortReq, stopPhase,
           steered, otherTurn, mark, lost, outcome, why, completions>>
vars == <<dbVars, srvVars, tVars>>

User(id) == [k |-> "user", of |-> id]
Asst(id) == [k |-> "asst", of |-> id]
InHist(e) == \E i \in 1..Len(hist) : hist[i] = e
\* The last user or assistant message of the history is a user message.
LastIsUser == Len(hist) > 0 /\ hist[Len(hist)].k = "user"

Init ==
    /\ rows = {}
    /\ hist \in InitHistories
    /\ acts = 0
    /\ took1 = FALSE
    /\ srv = [s \in Servers |-> IF s = "s1" THEN "up" ELSE "off"]
    /\ req = [s \in Servers |-> None]
    /\ run = [s \in Servers |-> "idle"]
    /\ took = [s \in Servers |-> {}]
    /\ intr = [s \in Servers |-> FALSE]
    /\ outbox = [s \in Servers |-> <<>>]
    /\ att = 1
    /\ phase = "pre"
    /\ on = "s1"
    /\ promptOut = FALSE
    /\ inputId = None
    /\ effect = FALSE
    /\ abortReq = FALSE
    /\ stopPhase = None
    /\ steered = FALSE
    /\ otherTurn \in BOOLEAN
    /\ mark = NoMark
    /\ lost = [kind |-> None, promptOut |-> FALSE, input |-> None]
    /\ outcome = "none"
    /\ why = None
    /\ completions = 0

\* emit({kind: "turn_completed"}): the turnEmitter's settled flag lets one
\* through; phase "done" is that flag.
Complete(o, w) ==
    /\ outcome' = o
    /\ why' = w
    /\ phase' = "done"
    /\ completions' = completions + 1

(***************************************************************************)
(* The server. Each step writes to the database first and puts its frame  *)
(* in the outbox; SEmit sends a frame later. A frozen or dead server      *)
(* takes no step, so it can stop between a write and its frame.            *)
(***************************************************************************)
Up(s) == srv[s] = "up"

\* The prompt route: an inbox row, a run scheduled (resume), and the answer
\* with the row's id. OpenCode 2.6.7's Session.prompt admits the row, wakes
\* the session's runner on a fiber of its own and returns the row, without
\* waiting for the run (README, A8). The attempt that sent the prompt reads
\* the id when it still waits on this server; a later attempt drops it
\* (runAttempt: attempt !== mine), and an aborted request reads nothing.
SEnqueue(s) ==
    /\ Up(s) /\ req[s] /= None
    /\ rows' = rows \cup {req[s]}
    /\ req' = [req EXCEPT ![s] = None]
    /\ run' = [run EXCEPT ![s] = IF @ = "idle" THEN "sched" ELSE @]
    /\ outbox' = [outbox EXCEPT ![s] = Append(@, EnqueuedFrame)]
    /\ IF phase = "stream" /\ on = s /\ req[s] = Input(att)
       THEN inputId' = req[s]
       ELSE UNCHANGED inputId
    /\ UNCHANGED <<hist, acts, took1, took, intr, srv, att, phase, on,
                   promptOut, effect, abortReq, stopPhase, steered, otherTurn,
                   mark, lost, outcome, why, completions>>

\* The run promotes every pending row with its prompt (A3).
STake(s) ==
    /\ Up(s) /\ run[s] = "sched" /\ ~intr[s] /\ rows /= {}
    /\ took' = [took EXCEPT ![s] = rows]
    /\ rows' = {}
    /\ took1' = (took1 \/ "i1" \in rows)
    /\ IF DeliverPersisted
       THEN /\ hist' = hist \o
                   (IF "i1" \in rows /\ "i2" \in rows
                    THEN <<User("i1"), User("i2")>>
                    ELSE <<User(CHOOSE i \in rows : TRUE)>>)
            /\ run' = [run EXCEPT ![s] = "delivered"]
            /\ outbox' = [outbox EXCEPT ![s] = Append(@, DeliveredFrame)]
       ELSE /\ run' = [run EXCEPT ![s] = "took"]
            /\ UNCHANGED <<hist, outbox>>
    /\ UNCHANGED <<acts, srv, req, intr, tVars>>

\* Only without A5: the history write of what the run took, after the take.
SWriteUser(s) ==
    /\ ~DeliverPersisted
    /\ Up(s) /\ run[s] \in {"took", "actedUnwritten"}
    /\ hist' = hist \o
           (IF took[s] = {"i1", "i2"} THEN <<User("i1"), User("i2")>>
            ELSE <<User(CHOOSE i \in took[s] : TRUE)>>)
    /\ run' = [run EXCEPT ![s] = IF @ = "took" THEN "delivered" ELSE "acted"]
    /\ outbox' = [outbox EXCEPT ![s] = Append(@, DeliveredFrame)]
    /\ UNCHANGED <<rows, acts, took1, srv, req, took, intr, tVars>>

\* The run acts on what it took: its reply is written, its tool runs.
SAct(s) ==
    /\ Up(s) /\ ~intr[s]
    /\ \/ run[s] = "delivered"
       \/ ~DeliverPersisted /\ run[s] = "took"
    /\ acts' = IF took[s] \cap TurnInputs /= {} THEN acts + 1 ELSE acts
    /\ IF run[s] = "delivered"
       THEN /\ hist' = Append(hist, Asst(CHOOSE i \in took[s] : TRUE))
            /\ run' = [run EXCEPT ![s] = "acted"]
            /\ outbox' = [outbox EXCEPT ![s] = Append(@, ActedFrame)]
       ELSE /\ run' = [run EXCEPT ![s] = "actedUnwritten"]
            /\ UNCHANGED <<hist, outbox>>
    /\ UNCHANGED <<rows, took1, srv, req, took, intr, tVars>>

SFinish(s) ==
    /\ Up(s) /\ run[s] = "acted"
    /\ run' = [run EXCEPT ![s] = "done"]
    /\ outbox' = [outbox EXCEPT ![s] = Append(@, DoneFrame)]
    /\ UNCHANGED <<dbVars, srv, req, took, intr, tVars>>

\* The interrupt ends the run; queued input stays parked (abort: T5).
SInterrupt(s) ==
    /\ Up(s) /\ intr[s] /\ run[s] \notin {"done", "intr"}
    /\ run' = [run EXCEPT ![s] = "intr"]
    /\ outbox' = [outbox EXCEPT ![s] = Append(@, InterruptedFrame)]
    /\ UNCHANGED <<dbVars, srv, req, took, intr, tVars>>

\* A frame leaves the server. The transport reads it only when it reads
\* that server's stream for the current attempt; otherwise it is lost.
Reading(s) == phase = "stream" /\ on = s
SEmit(s) ==
    /\ Up(s) /\ outbox[s] /= <<>>
    /\ LET f == Head(outbox[s]) IN
       /\ outbox' = [outbox EXCEPT ![s] = Tail(@)]
       /\ IF ~Reading(s) \/ f \in RUN_START_FRAMES
          THEN UNCHANGED <<tVars>>
          ELSE IF f \notin {DoneFrame, InterruptedFrame}
          THEN /\ effect' = TRUE
               /\ UNCHANGED <<att, phase, on, promptOut, inputId, abortReq, stopPhase,
                              steered, otherTurn, mark, lost, outcome, why,
                              completions>>
          ELSE /\ Complete(IF f = DoneFrame THEN "ok" ELSE "interrupted", None)
               /\ UNCHANGED <<att, on, promptOut, inputId, effect, abortReq, stopPhase,
                              steered, otherTurn, mark, lost>>
    /\ UNCHANGED <<dbVars, srv, req, run, took, intr>>

\* The server goes silent (GitHub #87) or exits.
Freeze(s) ==
    /\ srv[s] = "up"
    /\ srv' = [srv EXCEPT ![s] = "frozen"]
    /\ UNCHANGED <<dbVars, req, run, took, intr, outbox, tVars>>
Die(s) ==
    /\ srv[s] \in {"up", "frozen"}
    /\ srv' = [srv EXCEPT ![s] = "dead"]
    /\ UNCHANGED <<dbVars, req, run, took, intr, outbox, tVars>>

(***************************************************************************)
(* The transport.                                                          *)
(***************************************************************************)

\* The steps before the prompt (session, settings, model), then the prompt.
\* A stop meanwhile ends the turn: no prompt is out.
TPrompt ==
    /\ phase = "pre"
    /\ IF abortReq
       THEN /\ Complete("interrupted", None)
            /\ UNCHANGED <<att, on, promptOut, inputId, effect, abortReq, stopPhase,
                           steered, otherTurn, mark, lost, req>>
       ELSE /\ req' = [req EXCEPT ![on] = Input(att)]
            /\ promptOut' = TRUE
            /\ inputId' = IF ClientId THEN Input(att) ELSE None
            /\ phase' = "stream"
            /\ UNCHANGED <<att, on, effect, abortReq, stopPhase, steered, otherTurn, mark,
                           lost, outcome, why, completions>>
    /\ UNCHANGED <<dbVars, srv, run, took, intr, outbox>>

\* steer(): only while the prompt is out; it counts as an effect.
TSteer ==
    /\ phase = "stream" /\ ~abortReq /\ ~steered
    /\ steered' = TRUE
    /\ effect' = TRUE
    /\ UNCHANGED <<dbVars, srvVars, att, phase, on, promptOut, inputId,
                   abortReq, stopPhase, otherTurn, mark, lost, outcome, why, completions>>

\* abort(): during the retry wait it only marks the turn; during the checks
\* it ends the bounded wait; on a running turn it interrupts the session.
TStop ==
    /\ phase /= "done" /\ ~abortReq
    /\ abortReq' = TRUE
    /\ stopPhase' = phase
    /\ IF phase \in {"checking", "cancel"}
       THEN /\ Complete("interrupted", None)
            /\ UNCHANGED intr
       ELSE /\ intr' = IF phase = "stream"
                       THEN [intr EXCEPT ![on] = TRUE] ELSE intr
            /\ UNCHANGED <<phase, outcome, why, completions>>
    /\ UNCHANGED <<dbVars, srv, req, run, took, outbox, att, on,
                   promptOut, inputId, effect, steered, otherTurn, mark, lost>>

\* A server loss under the attempt: "stopped" when its process is gone,
\* "unresponsive" when it missed a deadline (it may still be running).
\* serverLoss(): only the first attempt, with no effect and no stop, retries.
LossKinds(s) ==
    IF srv[s] = "dead" THEN {"stopped"}
    ELSE IF srv[s] = "frozen" \/ (SlowVerdict /\ srv[s] = "up")
    THEN {"unresponsive"} ELSE {}
TLoss(kind) ==
    /\ phase \in {"pre", "stream", "checking", "cancel"}
    /\ kind \in LossKinds(on)
    /\ mark' = IF kind = "unresponsive"
               THEN [s |-> on, after |-> (promptOut \/
                       (mark.s = on /\ mark.after))]
               ELSE mark
    /\ IF att = 1 /\ ~effect /\ ~abortReq
       THEN \* retry(): the stream is dropped, the turn stays open.
            /\ lost' = [kind |-> kind, promptOut |-> promptOut,
                        input |-> inputId]
            /\ att' = 2
            /\ phase' = "retryWait"
            /\ promptOut' = FALSE
            /\ inputId' = None
            /\ UNCHANGED <<on, effect, abortReq, stopPhase, steered, otherTurn, outcome,
                           why, completions>>
       ELSE /\ Complete("failed", IF att = 1 THEN "effect" ELSE "lost2")
            /\ UNCHANGED <<att, on, promptOut, inputId, effect, abortReq, stopPhase,
                           steered, otherTurn, lost>>
    /\ UNCHANGED <<dbVars, srvVars>>
\* A loss the transport must see: its server froze or exited.
TLossDue ==
    /\ srv[on] \in {"frozen", "dead"}
    /\ \E kind \in LossKinds(on) : TLoss(kind)

\* The retry's beginTurn: validateServerForTurn. A marked server is replaced
\* when the mark came after a prompt or no other turn runs on it; the
\* helper stops it first (A2). Otherwise a server that answers keeps the
\* turn, and one that does not fails it, as another turn still runs there.
Replaceable ==
    \/ srv["s1"] = "dead"
    \/ mark.s = "s1" /\ (mark.after \/ ~otherTurn)
Next2 == IF lost.promptOut THEN "checking" ELSE "pre"
TRetryBegin ==
    /\ phase = "retryWait"
    /\ IF Replaceable
       THEN /\ srv' = [srv EXCEPT !["s1"] =
                         IF KillBeforeReplace THEN "dead" ELSE @,
                       !["s2"] = "up"]
            /\ on' = "s2"
            /\ IF abortReq
               THEN /\ Complete("interrupted", None)
               ELSE /\ phase' = Next2
                    /\ UNCHANGED <<outcome, why, completions>>
       ELSE IF srv["s1"] = "up"
       THEN /\ UNCHANGED <<srv, on>>
            /\ IF abortReq
               THEN /\ Complete("interrupted", None)
               ELSE /\ phase' = Next2
                    /\ UNCHANGED <<outcome, why, completions>>
       ELSE /\ UNCHANGED <<srv, on>>
            /\ Complete("failed", "lost2")
    /\ UNCHANGED <<dbVars, req, run, took, intr, outbox, att, promptOut,
                   inputId, effect, abortReq, stopPhase, steered, otherTurn, mark, lost>>

\* clearLostInput: read the replacement's history. An input it holds was
\* taken. With no id (only without ClientId, the code before task 864e01b1),
\* a user message as the last message counted as taken.
TCheck ==
    /\ phase = "checking" /\ Up(on)
    /\ LET taken == IF lost.input /= None THEN InHist(User(lost.input))
                    ELSE LastIsUser
       IN IF taken
          THEN Complete("failed", "taken")
          ELSE /\ phase' = "cancel"
               /\ UNCHANGED <<outcome, why, completions>>
    /\ UNCHANGED <<dbVars, srvVars, att, on, promptOut, inputId, effect,
                   abortReq, stopPhase, steered, otherTurn, mark, lost>>

\* cancelPendingInput: the lost input's row, or with no id (only without
\* ClientId) every pending user row. A row already gone is fine (404).
TCancel ==
    /\ phase = "cancel" /\ Up(on)
    /\ rows' = IF lost.input /= None THEN rows \ {lost.input} ELSE {}
    /\ phase' = "pre"
    /\ UNCHANGED <<hist, acts, took1, srvVars, att, on, promptOut, inputId,
                   effect, abortReq, stopPhase, steered, otherTurn, mark, lost, outcome,
                   why, completions>>

\* The turn ended: nothing more happens to it. The servers can still step.
Done == phase = "done" /\ UNCHANGED vars

ServerStep(s) ==
    \/ SEnqueue(s) \/ STake(s) \/ SWriteUser(s) \/ SAct(s)
    \/ SFinish(s) \/ SInterrupt(s) \/ SEmit(s)

Next ==
    \/ \E s \in Servers : ServerStep(s) \/ Freeze(s) \/ Die(s)
    \/ TPrompt \/ TSteer \/ TStop
    \/ \E kind \in {"stopped", "unresponsive"} : TLoss(kind)
    \/ TRetryBegin \/ TCheck \/ TCancel
    \/ Done

\* Fairness: the transport's own steps, a due loss verdict, and a server
\* that is up. Freezes, deaths, stops, steers and a loss verdict on a
\* server that is up are never forced.
Fairness ==
    /\ WF_vars(TPrompt) /\ WF_vars(TRetryBegin) /\ WF_vars(TCheck)
    /\ WF_vars(TCancel) /\ WF_vars(TLossDue)
    /\ \A s \in Servers : WF_vars(ServerStep(s))

Spec == Init /\ [][Next]_vars /\ Fairness

(***************************************************************************)
(* Properties.                                                             *)
(***************************************************************************)
TypeOK ==
    /\ att \in {1, 2}
    /\ phase \in {"pre", "stream", "retryWait", "checking", "cancel", "done"}
    /\ outcome \in {"none", "ok", "failed", "interrupted"}
    /\ \A s \in Servers : \A i \in 1..Len(outbox[s]) : outbox[s][i] \in Frames

\* No turn acts twice: at most one run acts on the turn's text.
NoDoubleAct == acts <= 1

\* The turn's text reaches the conversation once: the lost input and the
\* retry's input are never both in the history.
NoTextTwice == ~(InHist(User("i1")) /\ InHist(User("i2")))

\* The turn completes at most once (the attempt numbering and settled).
CompletesOnce == completions <= 1

\* A turn whose input no run took, with no steer and no stop, fails only
\* when the retry's server was lost too.
RetryWhenClean ==
    (phase = "done" /\ outcome = "failed" /\ ~took1 /\ ~steered /\ ~abortReq)
        => why = "lost2"

\* Every turn ends.
Termination == <>(phase = "done")

(***************************************************************************)
(* Witnesses: steps that must be reachable. Each is an invariant that      *)
(* check.sh expects TLC to break.                                          *)
(***************************************************************************)
W_RetriedOk == ~(phase = "done" /\ outcome = "ok" /\ att = 2 /\ on = "s2")
W_RetryRefused == ~(phase = "done" /\ why = "taken")
W_SecondLossFails == ~(phase = "done" /\ why = "lost2" /\ on = "s2")
W_StopInRetryWait ==
    ~(phase = "done" /\ outcome = "interrupted" /\ stopPhase = "retryWait")
W_RetryOnSameServer == ~(att = 2 /\ on = "s1" /\ phase = "stream")
W_LostServerActed == ~(phase = "done" /\ why = "taken" /\ acts = 1)
===============================================================================
