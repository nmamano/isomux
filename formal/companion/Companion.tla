------------------------------ MODULE Companion ------------------------------
(***************************************************************************)
(* The computer use companion (internal-docs/computer-use.md): pairing,   *)
(* per-app grants, Stop agent use and Unpair, the lock and the self-update *)
(* hand-over. formal/companion/README.md says what the model holds and     *)
(* proves.                                                                  *)
(*                                                                          *)
(* Step granularity. One companion process runs its JavaScript between two *)
(* awaits as one step: its own threads (the start, a call, the prompt, the *)
(* tray, the socket, the update, the shutdown) interleave only at awaits.  *)
(* Other processes (a second start, the watchdog, launchd, `--unpair`, the  *)
(* office) interleave at every file read or write, and a crash can come at *)
(* any line. A sync code path with a file step inside it is split at the   *)
(* file step, and the process is `busy` in between: only a crash or another *)
(* process moves then.                                                      *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

(***************************************************************************)
(* Conformance block: code constants the spec copies. conformance.test.ts  *)
(* compares each one with the code.                                         *)
(***************************************************************************)
\* BEGIN CONFORMANCE
\* companion/core.ts PromptAnswer: the member's answers at the grant prompt.
\* A closed or failed prompt is "deny" (prompt.ts).
PROMPT_ANSWERS == {"session", "always", "deny"}
\* companion/tray.ts TrayCommand: the picks of the companion's menu.
TRAY_COMMANDS == {"stop", "unpair", "open-log"}
\* companion/lock.ts LOCK_FILE and HANDOVER_FILE.
LOCK_FILE == "companion.pid"
HANDOVER_FILE == "companion.updating"
\* companion/lock.ts STOPPED_FILE: names a companion that stopped on purpose
\* but could not free LOCK_FILE.
STOPPED_FILE == "companion.stopped"
\* The socket frames the model uses: "call" (office -> companion), "unpair"
\* (companion -> office), "unpaired" and "refused" (office -> companion), and
\* the prompt card's "prompt" and "promptClosed" (companion -> office) and
\* "promptAnswer" (office -> companion). shared/computer-protocol.ts types
\* all but "refused", a string in companion/office.ts and
\* server/computer-service.ts only.
FRAME_KINDS == {"call", "unpair", "unpaired", "refused", "prompt",
                "promptAnswer", "promptClosed"}
\* END CONFORMANCE

(***************************************************************************)
(* Parameters. MC.tla and the .cfg files give them values.                 *)
(***************************************************************************)
CONSTANTS
    Platform,      \* "win" or "mac"
    Apps,          \* the apps an agent asks for
    MaxProcs,      \* process ids (companions, watchdogs, scripts, runs)
    MaxCalls,      \* calls the agent sends in all
    MaxLogins,     \* sign-ins after the first
    MaxStarts,     \* starts by the member (a double-click, Finder)
    MaxCrashes,    \* non-zero deaths of a companion (or of a watchdog with it)
    MaxChecks,     \* Windows: the scheduled task's checks that start one
    KillTreeOn,    \* Windows: a watchdog may die with its child (KillTree)
    MaxCodes,      \* pairing keys the member makes
    MaxUpdates,    \* update attempts in all
    MaxRevokes,    \* unpairs in Integrations
    InitPaired,    \* the computer starts paired
    UpdateOn,      \* the office serves a newer build
    CliOn,         \* the member may run `--unpair`
    \* The prompt card in the member's Inbox (task 1557fc23). MaxCards = 0
    \* turns it off: no card, and the models without it are as before.
    MaxCards,      \* card ids the companion makes in all
    MaxTaps,       \* answers the member taps on cards
    CardBugs,      \* ablations: "anyId" (an answer for any id of the app),
                   \* "noExpiry" (an answer for an expired card of the prompt)
    \* Failed file steps (task 047761b1): a file that cannot be removed.
    \* MaxFails = 0 turns them off.
    MaxFails,      \* failed removals of each process
    FailBugs,      \* ablations: "uncaught" (a failed step ends the process
                   \* non-zero), "unmarked" (no STOPPED_FILE),
                   \* "saysUnpaired" (never told that the credential stayed),
                   \* "askedOnly" (told only when the office was asked),
                   \* "answeredOnly" (told also after the office refused)
    \* Assumptions with an ablation each.
    ClickAtAwait,  \* A3: a tray click is handled only at an await
    FifoSocket     \* A4: the socket keeps the order of frames

ASSUME Platform \in {"win", "mac"}
ASSUME KillTreeOn \in BOOLEAN
ASSUME CardBugs \subseteq {"anyId", "noExpiry"}
ASSUME FailBugs \subseteq {"uncaught", "unmarked", "saysUnpaired",
                          "askedOnly", "answeredOnly"}
CardsOn == MaxCards > 0
\* The model keeps the lock, the hand-over and the stop mark apart.
ASSUME Cardinality({LOCK_FILE, HANDOVER_FILE, STOPPED_FILE}) = 3
\* The menu picks the model takes ("open-log" changes nothing it holds).
Picks == TRAY_COMMANDS \ {"open-log"}
ASSUME Picks = {"stop", "unpair"}

Procs == 1..MaxProcs
None == 0
Win == Platform = "win"
Mac == Platform = "mac"

\* Process kinds: a companion, its Windows watchdog, the Mac restart script
\* of an update, and a `--unpair` run.
Kinds == {"free", "comp", "wd", "script", "cli"}

\* The grant prompt of one app: none, shown, or ended with an answer whose
\* handler (core.ts authorize's .then) has not run yet.
NoPrompt == [a \in Apps |-> "none"]

Blank == [
    kind |-> "free", alive |-> FALSE, code |-> "none", bin |-> "old",
    viaL |-> FALSE, other |-> None,
    \* the start (main.ts main) and takeLock (lock.ts)
    main |-> "none", holder |-> None, held |-> FALSE,
    \* the shutdown (shutdown.ts)
    sd |-> "none", sdUnpair |-> FALSE, sdKeep |-> FALSE, stopping |-> FALSE,
    busy |-> "none",
    \* the tray: none, up, draining (closing); clicks taken by the helper,
    \* not handled
    tray |-> "none", clicks |-> {},
    \* the office connection (office.ts connect)
    conn |-> "none", letIn |-> FALSE, draining |-> FALSE, refused |-> FALSE,
    inbox |-> <<>>, auth |-> [t |-> "none", v |-> 0],
    \* the grant store (grants.ts GrantStore) in memory
    sess |-> {}, mem |-> {},
    \* one call (core.ts handleCall)
    cpc |-> "none", capp |-> "none", cn |-> 0, cok |-> TRUE,
    cAfter |-> FALSE, cAfterX |-> FALSE,
    \* the old companion whose update hand-over started this process (its
    \* new watchdog, its restart script and their companion), or None
    updOf |-> None,
    \* the member's "Always allow" choices when this process took an Unpair
    reqAlways |-> {},
    \* live.driver is set; the shutdown stopped this driver supervisor; the
    \* shutdown ends with a message box; the office answered the unpair
    drvSet |-> FALSE, drvStop |-> FALSE, msg |-> FALSE, told |-> FALSE,
    prm |-> NoPrompt,
    \* the prompt card (core.ts): the shown prompt's instance (a ghost, for
    \* CardOwn), its live card id (0: none, or expired) and every card id
    \* it had
    pn |-> [a \in Apps |-> 0], cid |-> [a \in Apps |-> 0],
    cids |-> [a \in Apps |-> {}],
    \* the update (update.ts attempt)
    upd |-> "idle",
    driver |-> "none",
    \* failed file steps so far; the last removal of office.json failed; the
    \* shutdown asked the office to unpair; STOPPED_FILE names this process
    \* (lock.ts releaseLock); the member read a wrong outcome of an Unpair
    \* (ghost, UnpairTold)
    fails |-> 0, kept |-> FALSE, asked |-> FALSE, marked |-> FALSE,
    lied |-> FALSE]

VARIABLES
    P,           \* Procs -> process record
    nProcs,      \* ids used
    \* files of the computer
    lockFile,    \* companion.pid: a pid or None
    handover,    \* companion.updating: a pid or None
    configFile,  \* office.json: a credential or None
    grantsFile,  \* grants.json: the "Always allow" apps
    installed,   \* the installed binary: "old" or "new"
    runEntry,    \* Windows Run entry / Mac LaunchAgent plist
    \* launchd (Mac)
    jobLoaded, jobProc,
    \* the office
    creds,       \* valid credentials
    nCreds,
    codeLive,    \* the member's live pairing code, or None
    nCodes,
    osock,       \* Procs -> the office's side: none, pending, open, closed
    ocred,       \* Procs -> the credential of the office's socket
    outbox,      \* Procs -> frames from the companion to the office
    \* bounds
    nCalls, nLogins, nStarts, nChecks, nCrashes, nUpdates, nRevokes,
    \* ghosts: the member's requests and what happened after them
    memberAlways,  \* apps the member allowed always since the last unpair
    reqClick,      \* the member clicked Stop or Unpair (or ran --unpair)
    reqHandled,    \* a companion handled such a request
    crashAfterReq, \* a companion crashed after the request
    unpairPending, \* processes that handle an unpair and have not exited
    revoked,       \* credentials revoked in Integrations or by an unpair
    badStart,      \* a companion took the lock after a click
    badStrict,     \* the same, or an admitted call acted, crash or not
    badUnpair,     \* an unpair request ended with the computer paired
    reqN,          \* unpair requests so far (a call sent before the last
                   \* one is in flight, not after it)
    alwaysAtReq,   \* "Always allow" choices an unpair meant to clear when
                   \* its companion crashed first (A5 excuses only these)
    badAdmit,      \* a call admitted after a handled request acted
    badGrant,      \* an act with no grant of the member
    badPair,       \* the office broke a pairing rule
    cv,            \* the prompt cards: the office's open cards, the ids
                   \* and prompt instances made, the member's taps and
                   \* answers (ghost), and CardOwn's and CardShortLife's flags
    wit            \* witnesses reached

vars == <<P, nProcs, lockFile, handover, configFile, grantsFile, installed,
          runEntry, jobLoaded, jobProc, creds, nCreds, codeLive, nCodes,
          osock, ocred, outbox, nCalls, nLogins, nStarts, nChecks, nCrashes,
          nUpdates, nRevokes, memberAlways, reqClick, reqHandled,
          crashAfterReq, unpairPending, revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit,
          badGrant, badPair, cv, wit>>

Init ==
    /\ P = [p \in Procs |-> Blank]
    /\ nProcs = 0
    /\ lockFile = None /\ handover = None
    /\ configFile = IF InitPaired THEN 1 ELSE None
    /\ grantsFile \in SUBSET Apps
    /\ installed = "old"
    /\ runEntry = TRUE
    /\ jobLoaded = FALSE /\ jobProc = None
    /\ creds = IF InitPaired THEN {1} ELSE {}
    /\ nCreds = IF InitPaired THEN 1 ELSE 0
    /\ codeLive = None /\ nCodes = 0
    /\ osock = [p \in Procs |-> "none"]
    /\ ocred = [p \in Procs |-> 0]
    /\ outbox = [p \in Procs |-> <<>>]
    /\ nCalls = 0 /\ nLogins = 0 /\ nStarts = 0 /\ nChecks = 0 /\ nCrashes = 0
    /\ nUpdates = 0 /\ nRevokes = 0
    \* The grants on disk at the start are the member's own.
    /\ memberAlways = grantsFile
    /\ reqClick = FALSE /\ reqHandled = FALSE /\ crashAfterReq = FALSE
    /\ unpairPending = {}
    /\ revoked = {}
    /\ badStart = FALSE /\ badStrict = FALSE /\ badUnpair = FALSE /\ reqN = 0 /\ alwaysAtReq = {}
    /\ badAdmit = FALSE /\ badGrant = FALSE
    /\ badPair = FALSE
    /\ cv = [cards |-> {}, nIds |-> 0, nInst |-> 0, nTaps |-> 0,
             answered |-> {}, took |-> {}, bad |-> FALSE, late |-> FALSE]
    /\ wit = {}

-----------------------------------------------------------------------------
(* Helpers *)

Alive(p) == P[p].alive
Comp(p) == P[p].kind = "comp" /\ P[p].alive
\* No sync code path of p is half done: p's own threads may run.
Free(p) == Alive(p) /\ P[p].busy = "none"
NewId == nProcs + 1
CanSpawn == nProcs < MaxProcs

\* A new companion process at id i.
CompRec(bin, viaL, updOf) ==
    [Blank EXCEPT !.kind = "comp", !.alive = TRUE, !.bin = bin,
                  !.viaL = viaL, !.main = "lk1", !.updOf = updOf]
WdRec(bin, updOf) ==
    [Blank EXCEPT !.kind = "wd", !.alive = TRUE, !.bin = bin,
                  !.main = "wstart", !.updOf = updOf]

\* Frames of the socket. Office -> companion: call, paired, ready, refused,
\* unpaired, close. Companion -> office: hello, unpair.
Frame(k, v) == [k |-> k, v |-> v]

\* The office's socket of p is gone (companion side closed or lost).
SockGone(p) == osock' = [osock EXCEPT ![p] = "closed"]

\* Connection stop (office.ts stop): stopped for good, the socket closes.
Stopped(r) == [r EXCEPT !.conn = "closed", !.inbox = <<>>]

\* shutdown.ts shutdown(after): the sync part up to its first await. A
\* second call joins the first: an unpair joins (it is read after the icon
\* closes), with a message when the shutdown under way is not an unpair (a
\* Stop closed the socket, or the refused path's reason); every other
\* option is dropped.
Shutdown(r, unpair, tell, keep) ==
    IF r.stopping
    THEN IF unpair /\ ~r.sdUnpair
         THEN [r EXCEPT !.sdUnpair = TRUE, !.msg = TRUE]
         ELSE r
    \* connection.unpair() sends the frame only when the office let the
    \* socket in; else it resolves false at once, and the await on a
    \* settled promise resumes before any socket frame: the close follows
    \* in the same step.
    ELSE IF tell /\ r.conn = "open"
    THEN [r EXCEPT !.stopping = TRUE, !.sdUnpair = unpair, !.sdKeep = keep,
                   !.asked = MaxFails > 0,
                   !.sd = "unpw", !.conn = "unpairing"]
    ELSE [Stopped(r) EXCEPT !.stopping = TRUE, !.sdUnpair = unpair,
                            !.sdKeep = keep, !.sd = "drv",
                            \* With no live.driver, `await undefined`
                            \* resumes before any I/O: tray.close starts
                            \* in the same turn.
                            !.busy = IF r.drvSet THEN "none" ELSE "drv0",
                            \* live.driver.stop() runs now: a start in
                            \* flight rejects (driver-daemon.ts `stopped`).
                            !.drvStop = r.drvSet,
                            \* Unpair with no office to tell: a message.
                            !.msg = tell]

\* The unpair frame goes out with the shutdown that starts the unpair.
SendUnpair(p, before, after) ==
    outbox' = IF before.conn = "open" /\ after.conn = "unpairing"
              THEN [outbox EXCEPT ![p] = Append(@, Frame("unpair", 0))]
              ELSE outbox

\* The office side follows the companion's connection.
OSockAfter(p, after) ==
    IF after.conn \in {"closed", "none"} THEN "closed" ELSE osock[p]

\* A8: a start is under way, other than one that the update hand-over of a
\* companion in `own` started: a companion that has not taken the lock or
\* given up, a watchdog about to start one, a restart script, or a restart
\* after a non-zero exit that the watchdog or launchd owes.
StartUnderWay(own) ==
    \/ \E q \in Procs :
         /\ Alive(q) /\ P[q].updOf \notin own
         /\ \/ P[q].kind = "comp" /\ ~P[q].held
            \/ P[q].kind = "wd" /\ P[q].main = "wstart"
            \/ P[q].kind = "script"
            \/ /\ P[q].kind = "wd" /\ P[q].main = "wwait"
               /\ ~Alive(P[q].other) /\ P[P[q].other].code = "nonzero"
    \/ Mac /\ jobProc # None /\ ~Alive(jobProc)
          /\ P[jobProc].code = "nonzero"

\* A companion comes back into service (connects with a credential) after
\* a click: the property StopWins counts it.
BackAfterClick == reqClick /\ ~crashAfterReq

-----------------------------------------------------------------------------
(* The member *)

\* A sign-in: every earlier process has ended. Windows starts the Run
\* entry's watchdog; the Mac loads the LaunchAgent, whose RunAtLoad starts
\* the companion.
Login ==
    /\ nLogins < MaxLogins + 1
    /\ \A p \in Procs : ~Alive(p)
    /\ runEntry
    /\ CanSpawn
    /\ nLogins' = nLogins + 1
    /\ reqClick' = FALSE /\ reqHandled' = FALSE /\ crashAfterReq' = FALSE
    /\ nProcs' = NewId
    /\ IF Win
       THEN /\ P' = [P EXCEPT ![NewId] = WdRec(installed, None)]
            /\ UNCHANGED <<cv, jobLoaded, jobProc>>
       ELSE /\ P' = [P EXCEPT ![NewId] = CompRec(installed, TRUE, None)]
            /\ jobLoaded' = TRUE /\ jobProc' = NewId
    /\ UNCHANGED <<cv, lockFile, handover, configFile, grantsFile, installed,
                   runEntry, creds, nCreds, codeLive, nCodes, osock, ocred,
                   outbox, nCalls, nStarts, nChecks, nCrashes, nUpdates, nRevokes,
                   memberAlways, unpairPending, revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit,
                   badGrant, badPair, wit>>

\* The member starts the companion by hand (a double-click; on the Mac the
\* program from Finder, outside launchd), also while one runs.
MemberStart ==
    /\ nStarts < MaxStarts
    /\ CanSpawn
    /\ nStarts' = nStarts + 1
    /\ reqClick' = FALSE /\ reqHandled' = FALSE /\ crashAfterReq' = FALSE
    /\ nProcs' = NewId
    /\ P' = [P EXCEPT ![NewId] = IF Win THEN WdRec(installed, None)
                                 ELSE CompRec(installed, FALSE, None)]
    /\ UNCHANGED <<cv, lockFile, handover, configFile, grantsFile, installed,
                   runEntry, jobLoaded, jobProc, creds, nCreds, codeLive,
                   nCodes, osock, ocred, outbox, nCalls, nLogins, nCrashes,
                   nUpdates, nRevokes, memberAlways, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit, nChecks>>

\* The member picks Stop agent use or Unpair in the menu of a visible icon.
\* The helper prints the pick; the companion reads it at an await
\* (HandleClick).
Click(p, c) ==
    /\ Comp(p) /\ P[p].tray = "up"
    /\ c \notin P[p].clicks
    \* A8: no start is under way but this companion's own update's.
    /\ ~StartUnderWay({p})
    /\ P' = [P EXCEPT ![p].clicks = @ \cup {c}]
    /\ reqClick' = TRUE
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* The member answers a grant prompt. A closed prompt is "deny".
Answer(p, a, ans) ==
    /\ Comp(p) /\ P[p].prm[a] = "shown"
    /\ P' = [P EXCEPT ![p].prm[a] = ans]
    /\ memberAlways' = IF ans = "always" THEN memberAlways \cup {a}
                       ELSE memberAlways
    /\ cv' = IF CardsOn
             THEN [cv EXCEPT !.answered = @ \cup {<<p, P[p].pn[a], ans>>}]
             ELSE cv
    /\ UNCHANGED <<nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* A new pairing key in Integrations: it voids the member's earlier one.
IssueCode ==
    /\ nCodes < MaxCodes
    /\ nCodes' = nCodes + 1
    /\ codeLive' = nCodes + 1
    /\ UNCHANGED <<cv, P, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   osock, ocred, outbox, nCalls, nLogins, nStarts, nChecks, nCrashes,
                   nUpdates, nRevokes, memberAlways, reqClick, reqHandled,
                   crashAfterReq, unpairPending, revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq,
                   badAdmit, badGrant, badPair, wit>>

\* The code passes its 5 minutes.
ExpireCode ==
    /\ codeLive # None
    /\ codeLive' = None
    /\ UNCHANGED <<cv, P, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   nCodes, osock, ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* Unpair in Integrations (computer.revokeOne): the office forgets the
\* credential and refuses its live sockets.
Revoke(c) ==
    /\ nRevokes < MaxRevokes
    /\ c \in creds
    /\ nRevokes' = nRevokes + 1
    /\ creds' = creds \ {c}
    /\ revoked' = revoked \cup {c}
    /\ memberAlways' = {}
    /\ reqN' = reqN + 1
    /\ UNCHANGED alwaysAtReq
    /\ LET hit == {q \in Procs : osock[q] = "open" /\ ocred[q] = c}
       IN /\ osock' = [q \in Procs |-> IF q \in hit THEN "closed"
                                       ELSE osock[q]]
          /\ P' = [q \in Procs |->
                     IF q \in hit
                     THEN [P[q] EXCEPT !.inbox = Append(Append(@,
                              Frame("refused", 0)), Frame("close", 0))]
                     ELSE P[q]]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, nCreds,
                   codeLive, nCodes, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, reqClick, reqHandled,
                   crashAfterReq, unpairPending, badStart, badStrict, badUnpair, badAdmit,
                   badGrant, badPair, wit>>

\* The member runs `isomux-companion --unpair` (shutdown.ts unpairCommand):
\* it takes the lock first and tells no office.
CliStart ==
    /\ CliOn
    \* A8, as for a click.
    /\ ~StartUnderWay({})
    /\ nStarts < MaxStarts
    /\ CanSpawn
    /\ nStarts' = nStarts + 1
    /\ nProcs' = NewId
    /\ P' = [P EXCEPT ![NewId] = [Blank EXCEPT !.kind = "cli",
                                    !.alive = TRUE, !.main = "c1"]]
    /\ UNCHANGED <<cv, lockFile, handover, configFile, grantsFile, installed,
                   runEntry, jobLoaded, jobProc, creds, nCreds, codeLive,
                   nCodes, osock, ocred, outbox, nCalls, nLogins, nCrashes,
                   nUpdates, nRevokes, memberAlways, reqClick, reqHandled,
                   crashAfterReq, unpairPending, revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq,
                   badAdmit, badGrant, badPair, wit, nChecks>>

-----------------------------------------------------------------------------
(* The office (server/computer-service.ts, computer-store.ts,              *)
(* device-pairing.ts). It handles each frame of a socket in order.         *)

\* The agent sends a call to an open socket of a valid credential. One
\* agent waits for each answer: at most one call per companion.
OfficeCall(p, a) ==
    /\ nCalls < MaxCalls
    /\ osock[p] = "open" /\ ocred[p] \in creds
    /\ P[p].cpc = "none"
    /\ \A i \in 1..Len(P[p].inbox) : P[p].inbox[i].k # "call"
    /\ nCalls' = nCalls + 1
    /\ P' = [P EXCEPT ![p].inbox =
                Append(@, Frame("call", [a |-> a, n |-> reqN]))]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* A hello with a code (ComputerStore.redeem) or a credential.
OfficeHello(p) ==
    /\ outbox[p] # <<>> /\ Head(outbox[p]).k = "hello"
    /\ osock[p] = "pending"
    /\ outbox' = [outbox EXCEPT ![p] = Tail(@)]
    /\ LET auth == Head(outbox[p]).v
           open(c) == {q \in Procs : osock[q] = "open" /\ ocred[q] = c}
       IN
       IF auth.t = "code"
       THEN IF auth.v = codeLive /\ codeLive # None
            THEN \* Single use; a re-pair replaces the entries with the
                 \* same name and no live socket (one computer, one name).
                 LET c == nCreds + 1
                     replaced == {d \in creds : open(d) = {}}
                 IN /\ nCreds' = c
                    /\ creds' = (creds \ replaced) \cup {c}
                    /\ revoked' = revoked \cup replaced
                    /\ codeLive' = None
                    /\ osock' = [osock EXCEPT ![p] = "open"]
                    /\ ocred' = [ocred EXCEPT ![p] = c]
                    /\ P' = [P EXCEPT ![p].inbox = Append(@,
                                                 Frame("paired", c))]
                    /\ badPair' = (badPair \/ \E d \in replaced :
                                                  open(d) # {})
                    /\ wit' = IF replaced # {} THEN wit \cup {"replaced"}
                              ELSE wit
            ELSE /\ osock' = [osock EXCEPT ![p] = "closed"]
                 /\ P' = [P EXCEPT ![p].inbox = Append(Append(@,
                             Frame("refused", 0)), Frame("close", 0))]
                 /\ UNCHANGED <<cv, nCreds, creds, revoked, codeLive, ocred,
                                badPair, wit>>
       ELSE IF auth.v \in creds
            THEN \* The newest connection of a computer wins.
                 LET old == open(auth.v)
                 IN /\ osock' = [q \in Procs |->
                                  IF q = p THEN "open"
                                  ELSE IF q \in old THEN "closed"
                                  ELSE osock[q]]
                    /\ ocred' = [ocred EXCEPT ![p] = auth.v]
                    /\ P' = [q \in Procs |->
                              IF q = p
                              THEN [P[q] EXCEPT !.inbox =
                                      Append(@, Frame("ready", 0))]
                              ELSE IF q \in old
                              THEN [P[q] EXCEPT !.inbox =
                                      Append(@, Frame("close", 0))]
                              ELSE P[q]]
                    /\ badPair' = (badPair \/ auth.v \in revoked)
                    /\ UNCHANGED <<cv, nCreds, creds, revoked, codeLive, wit>>
            ELSE /\ osock' = [osock EXCEPT ![p] = "closed"]
                 /\ P' = [P EXCEPT ![p].inbox = Append(Append(@,
                             Frame("refused", 0)), Frame("close", 0))]
                 /\ UNCHANGED <<cv, nCreds, creds, revoked, codeLive, ocred,
                                badPair, wit>>
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, nCodes, nCalls,
                   nLogins, nStarts, nChecks, nCrashes, nUpdates, nRevokes,
                   memberAlways, reqClick, reqHandled, crashAfterReq,
                   unpairPending, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant>>

\* The unpair frame (computer-service.ts unpair): forget the socket's own
\* computer, answer "unpaired", close every socket of that credential. No
\* call leaves after it: the socket is closed.
OfficeUnpair(p) ==
    /\ outbox[p] # <<>> /\ Head(outbox[p]).k = "unpair"
    /\ outbox' = [outbox EXCEPT ![p] = Tail(@)]
    /\ IF osock[p] = "open"
       THEN LET c == ocred[p]
                hit == {q \in Procs : osock[q] = "open" /\ ocred[q] = c}
            IN /\ creds' = creds \ {c}
               /\ revoked' = revoked \cup {c}
               /\ osock' = [q \in Procs |-> IF q \in hit THEN "closed"
                                            ELSE osock[q]]
               /\ P' = [q \in Procs |->
                         IF q = p
                         THEN [P[q] EXCEPT !.inbox = Append(Append(@,
                                 Frame("unpaired", 0)), Frame("close", 0))]
                         ELSE IF q \in hit
                         THEN [P[q] EXCEPT !.inbox =
                                 Append(@, Frame("close", 0))]
                         ELSE P[q]]
       ELSE UNCHANGED <<cv, creds, revoked, osock, P>>
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, nCreds,
                   codeLive, nCodes, ocred, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, badStart, badStrict, badUnpair, reqN, alwaysAtReq,
                   badAdmit, badGrant, badPair, wit>>

-----------------------------------------------------------------------------
(* The prompt card (task 1557fc23): server/computer-prompts.ts and         *)
(* computer-service.ts on the office's side, core.ts and office.ts on the  *)
(* companion's. The member answers on the card or at the computer; the     *)
(* first answer wins.                                                      *)

\* What the card steps leave as they are, but P, outbox, memberAlways, cv.
CardOthers == <<nProcs, lockFile, handover, configFile, grantsFile,
                installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                codeLive, nCodes, osock, ocred, nCalls, nLogins, nStarts,
                nChecks, nCrashes, nUpdates, nRevokes, reqClick, reqHandled,
                crashAfterReq, unpairPending, revoked, badStart, badStrict,
                badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* The office reads a prompt frame: a card of that socket, while it is open
\* with a valid credential; a promptClosed frame closes that socket's card.
OfficePrompt(p) ==
    /\ outbox[p] # <<>> /\ Head(outbox[p]).k \in {"prompt", "promptClosed"}
    /\ outbox' = [outbox EXCEPT ![p] = Tail(@)]
    /\ LET f == Head(outbox[p])
       IN cv' = [cv EXCEPT !.cards =
                   IF f.k = "prompt"
                   THEN IF osock[p] = "open" /\ ocred[p] \in creds
                        THEN @ \cup {[s |-> p, id |-> f.v.id, a |-> f.v.a,
                                      inst |-> f.v.inst]}
                        ELSE @
                   ELSE {c \in @ : ~(c.s = p /\ c.id = f.v.id)}]
    /\ UNCHANGED <<P, memberAlways>>
    /\ UNCHANGED CardOthers

\* The member taps an answer on a card (asks.computerAnswer, a browser
\* session of the computer's member). The office sends it on the card's own
\* socket, only while that socket is open, and takes no second answer.
CardTap(c, ans) ==
    /\ cv.nTaps < MaxTaps
    /\ c \in cv.cards
    /\ osock[c.s] = "open"
    /\ P' = [P EXCEPT ![c.s].inbox = Append(@, Frame("promptAnswer",
                 [id |-> c.id, a |-> c.a, ans |-> ans]))]
    /\ memberAlways' = IF ans = "always" THEN memberAlways \cup {c.a}
                       ELSE memberAlways
    /\ cv' = [cv EXCEPT !.nTaps = @ + 1, !.cards = @ \ {c},
                        !.answered = @ \cup {<<c.s, c.inst, ans>>}]
    /\ UNCHANGED outbox
    /\ UNCHANGED CardOthers

\* PROMPT_REMOTE_MS passes (untimed: at any time): the card expires and
\* closes; the prompt at the computer stays.
CardExpire(p, a) ==
    /\ Free(p) /\ Comp(p)
    /\ P[p].prm[a] = "shown" /\ P[p].cid[a] # 0
    /\ P' = [P EXCEPT ![p].cid[a] = 0]
    /\ outbox' = IF P[p].conn = "open"
                 THEN [outbox EXCEPT ![p] = Append(@,
                         Frame("promptClosed", [id |-> P[p].cid[a]]))]
                 ELSE outbox
    /\ UNCHANGED <<memberAlways, cv>>
    /\ UNCHANGED CardOthers

\* After a ready or paired frame the companion sends its open cards again
\* (openPrompts): here at any time on a let-in socket, while the office has
\* no card of that socket for it and none is on its way.
CardResend(p, a) ==
    /\ Free(p) /\ Comp(p) /\ P[p].conn = "open"
    /\ P[p].prm[a] = "shown" /\ P[p].cid[a] # 0
    /\ ~\E c \in cv.cards : c.s = p /\ c.id = P[p].cid[a]
    /\ ~\E i \in 1..Len(outbox[p]) : outbox[p][i].k = "prompt"
                                     /\ outbox[p][i].v.id = P[p].cid[a]
    /\ outbox' = [outbox EXCEPT ![p] = Append(@, Frame("prompt",
                    [id |-> P[p].cid[a], a |-> a, inst |-> P[p].pn[a]]))]
    /\ UNCHANGED <<P, memberAlways, cv>>
    /\ UNCHANGED CardOthers

-----------------------------------------------------------------------------
(* A companion's start: takeLock (lock.ts), then main.ts main.            *)

\* Reads companion.pid and companion.updating. A fresh hand-over that
\* names the holder makes it wait for that pid. Freshness
\* (HANDOVER_STALE_MS) is untimed: a hand-over may read as stale (A6).
Lk1(p) ==
    /\ Free(p) /\ P[p].kind = "comp" /\ P[p].main = "lk1"
    /\ \E fresh \in BOOLEAN :
        LET holder == lockFile
            wait == fresh /\ holder # None /\ holder # p /\ handover = holder
        IN P' = [P EXCEPT ![p].holder = holder,
                          ![p].main = IF wait THEN "lkwait"
                                      ELSE "lkx"]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* Waits for the holder to exit; the 30 s limit is a free choice (A6).
LkWait(p) ==
    /\ Free(p) /\ P[p].main = "lkwait"
    /\ \/ /\ ~Alive(P[p].holder)
          /\ P' = [P EXCEPT ![p].main = "lkrm"]
       \/ /\ Alive(P[p].holder)
          /\ P' = [P EXCEPT ![p].main = "lkfail"]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

LkRm(p) ==
    /\ Free(p) /\ P[p].main = "lkrm"
    /\ handover' = None
    /\ P' = [P EXCEPT ![p].main = "lkx"]
    /\ UNCHANGED <<cv, nProcs, lockFile, configFile, grantsFile, installed,
                   runEntry, jobLoaded, jobProc, creds, nCreds, codeLive,
                   nCodes, osock, ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* Took the lock: companion.pid names this process.
Held(p) ==
    /\ P' = [P EXCEPT ![p].main = "setup", ![p].held = TRUE,
                      ![p].holder = None]
    /\ lockFile' = p
    /\ UNCHANGED <<cv, badStart, badStrict, badUnpair, reqN, alwaysAtReq>>
    /\ UNCHANGED wit

\* The OS file lock (lock.ts): the test and the take are one step, and a
\* dead holder holds nothing. The wait while the OS frees a dead holder's
\* lock (LOCK_BUSY_MS) is not modeled: the model frees it at the exit.
LkX(p) ==
    /\ Free(p) /\ P[p].main = "lkx"
    /\ IF lockFile # None /\ lockFile # p /\ Alive(lockFile)
       THEN /\ P' = [P EXCEPT ![p].main = "lkfail"]
            /\ UNCHANGED <<cv, lockFile, badStart, badStrict, badUnpair, reqN, alwaysAtReq, wit>>
       ELSE Held(p)
    /\ UNCHANGED <<cv, nProcs, handover, configFile, grantsFile, installed,
                   runEntry, jobLoaded, jobProc, creds, nCreds, codeLive,
                   nCodes, osock, ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badAdmit, badGrant, badPair>>

\* An exit: zero (on purpose) or non-zero (a crash). The watchdog and
\* launchd read the code.
\* A dead process keeps only its kind and exit code (one state per exit),
\* and what a failed file step left.
ExitRec(r, zero) ==
    [Blank EXCEPT !.kind = r.kind,
                  !.code = IF zero THEN "zero" ELSE "nonzero",
                  !.marked = r.marked, !.lied = r.lied]

\* p exits with its record as r.
ExitAs(p, r, zero) ==
    /\ P' = [P EXCEPT ![p] = ExitRec(r, zero)]
    /\ osock' = [osock EXCEPT ![p] = IF @ = "none" THEN "none" ELSE "closed"]
    /\ unpairPending' = unpairPending \ {p}

ExitVars(p, zero) == ExitAs(p, P[p], zero)

-----------------------------------------------------------------------------
(* Failed file steps (files.ts removeOrEmpty): a removal that fails also   *)
(* after its retries, with the file neither removed nor emptied.           *)

\* Whether the next removal of p fails: there is a file, and p has failures
\* left.
MayFail(p, there) ==
    IF there /\ P[p].fails < MaxFails THEN BOOLEAN ELSE {FALSE}
Uncaught(fail) == fail /\ "uncaught" \in FailBugs
Failed(r, fail) == IF fail THEN [r EXCEPT !.fails = @ + 1] ELSE r

\* releaseLock when companion.pid stays: STOPPED_FILE names p, so the
\* scheduled task does not take the dead pid for a crash (A14: the mark
\* itself is written).
Marked(r, fail) ==
    IF fail /\ "unmarked" \notin FailBugs
    THEN [Failed(r, fail) EXCEPT !.marked = TRUE] ELSE Failed(r, fail)

\* The end of an Unpair (shutdown.ts, unpairCommand): "still paired" when
\* office.json stayed, unless the office forgot this computer (it answered,
\* or it refused the credential).
SaysPaired(r) ==
    /\ r.kept
    /\ "saysUnpaired" \notin FailBugs
    /\ "askedOnly" \in FailBugs => r.asked
    /\ IF "answeredOnly" \in FailBugs THEN ~r.told \/ r.refused ELSE ~r.told

\* UnpairTold's ghost: a credential stayed that the office still accepts and
\* the member was not told, or the member was told so after a refusal.
Outcome(r) ==
    [r EXCEPT !.lied = \/ /\ configFile # None /\ configFile \in creds
                          /\ ~SaysPaired(r)
                       \/ SaysPaired(r) /\ r.refused,
              !.msg = @ \/ SaysPaired(r)]

\* "Already running": a message, then exit 0.
LkFail(p) ==
    /\ Free(p) /\ P[p].main = "lkfail"
    /\ ExitVars(p, TRUE)
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq,
                   badAdmit, badGrant, badPair, wit>>

\* After the lock: the saved credential, or the pairing dialog.
Setup(p) ==
    /\ Free(p) /\ P[p].main = "setup"
    /\ P' = [P EXCEPT ![p].main = IF configFile # None THEN "inst"
                                  ELSE "pairdlg",
                      ![p].auth = IF configFile # None
                                  THEN [t |-> "cred", v |-> configFile]
                                  ELSE @]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* The member pastes the key (the live code, or an old one), or cancels:
\* then the lock goes and the companion exits 0.
PairDialog(p) ==
    /\ Free(p) /\ P[p].main = "pairdlg"
    /\ \/ /\ \E k \in 1..MaxCodes :
               P' = [P EXCEPT ![p].main = "inst",
                              ![p].auth = [t |-> "code", v |-> k]]
          \* Pasting a key is the member's new start.
          /\ reqClick' = FALSE /\ reqHandled' = FALSE
          /\ crashAfterReq' = FALSE
          /\ UNCHANGED <<cv, lockFile, osock, unpairPending>>
       \/ /\ lockFile' = None
          /\ ExitVars(p, TRUE)
          /\ UNCHANGED <<cv, reqClick, reqHandled, crashAfterReq>>
    /\ UNCHANGED <<cv, nProcs, handover, configFile, grantsFile, installed,
                   runEntry, jobLoaded, jobProc, creds, nCreds, codeLive,
                   nCodes, ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit,
                   badGrant, badPair, wit>>

\* platform.install (the Run entry; the plist, not loaded) and the tray,
\* then `await ready.start()` of the driver.
Install(p) ==
    /\ Free(p) /\ P[p].main = "inst"
    /\ runEntry' = TRUE
    /\ P' = [P EXCEPT ![p].main = "ens", ![p].tray = "up"]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, jobLoaded, jobProc, creds, nCreds, codeLive,
                   nCodes, osock, ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* `await ensureDriver()` done (the first run downloads the driver), then
\* `live.driver = ready`. A shutdown that ran meanwhile stopped no driver,
\* so the start ends (main.ts goOn).
Ensure(p) ==
    /\ Free(p) /\ P[p].main = "ens"
    /\ P' = [P EXCEPT ![p].main = IF P[p].stopping THEN "end" ELSE "drv",
                      ![p].drvSet = TRUE]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* `await ready.start()` rejects when the shutdown stopped this supervisor
\* (driver-daemon.ts: stop() sets `stopped` at once); main().catch then
\* waits for the shutdown under way.
DriverUp(p) ==
    /\ Free(p) /\ P[p].main = "drv" /\ P[p].drvStop
    /\ P' = [P EXCEPT ![p].main = "end"]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* The driver is ready: the grant store reads grants.json, and connect()
\* sends the hello. A shutdown that started meanwhile closed only the
\* connection that existed then (none): this one opens anyway.
DriverUpConnect(p) ==
    /\ Free(p) /\ P[p].main = "drv" /\ ~P[p].drvStop
    /\ P' = [P EXCEPT ![p].main = "run", ![p].driver = "up",
                      ![p].mem = grantsFile, ![p].sess = {},
                      ![p].conn = "hello", ![p].inbox = <<>>]
    /\ osock' = [osock EXCEPT ![p] = "pending"]
    /\ outbox' = [outbox EXCEPT ![p] = <<Frame("hello", P[p].auth)>>]
    \* A pick still queued on this process is read at its next await.
    /\ LET back == P[p].auth.t = "cred" /\ P[p].clicks = {}
       IN /\ badStart' = (badStart \/ (BackAfterClick /\ back))
          /\ badStrict' = (badStrict \/ (reqClick /\ back))
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, ocred, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* The connection dials again after a close (office.ts retry).
Redial(p) ==
    /\ Free(p) /\ P[p].main = "run" /\ P[p].conn = "none"
    /\ P' = [P EXCEPT ![p].conn = "hello", ![p].inbox = <<>>]
    /\ osock' = [osock EXCEPT ![p] = "pending"]
    /\ outbox' = [outbox EXCEPT ![p] = <<Frame("hello", P[p].auth)>>]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, ocred, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* `await connection.done`: "refused" stops with an unpair.
MainDone(p) ==
    /\ Free(p) /\ P[p].main = "run" /\ P[p].conn = "closed"
    /\ LET r0 == [P[p] EXCEPT !.main = "end"]
           \* A join to a shutdown under way follows Shutdown's rule.
           r1 == IF ~P[p].refused THEN r0
                 ELSE IF r0.stopping THEN Shutdown(r0, TRUE, FALSE, FALSE)
                 ELSE [Shutdown(r0, TRUE, FALSE, FALSE) EXCEPT !.msg = TRUE]
       IN P' = [P EXCEPT ![p] = r1]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

-----------------------------------------------------------------------------
(* The tray: a pick reaches main.ts onCommand at an await. While the tray *)
(* closes ("draining"), a Stop or Unpair its helper printed still reaches *)
(* it (tray.ts close), and no new pick can be made.                       *)

\* An Unpair that lands on a shutdown under way joins it (Shutdown).
HandleClick(p, c) ==
    /\ IF ClickAtAwait THEN Free(p) ELSE Alive(p)
    /\ c \in P[p].clicks /\ P[p].tray \in {"up", "draining"}
    /\ LET r0 == [P[p] EXCEPT !.clicks = @ \ {c}]
           r1 == IF c = "stop" THEN Shutdown(r0, FALSE, FALSE, FALSE)
                 ELSE Shutdown(r0, TRUE, TRUE, FALSE)
           r2 == IF c = "unpair" THEN [r1 EXCEPT !.reqAlways = @ \cup memberAlways]
                 ELSE r1
       IN /\ P' = [P EXCEPT ![p] = r2]
          /\ SendUnpair(p, P[p], r2)
          /\ osock' = [osock EXCEPT ![p] = OSockAfter(p, r2)]
    \* A pick made before the member's next start is not a request after it.
    /\ reqHandled' = (reqHandled \/ reqClick)
    \* The member's unpair request: grants count from here.
    /\ memberAlways' = IF c = "unpair" THEN {} ELSE memberAlways
    \* One count per process: a repeated pick adds nothing.
    /\ reqN' = IF c = "unpair" /\ p \notin unpairPending THEN reqN + 1
              ELSE reqN
    /\ UNCHANGED alwaysAtReq
    /\ unpairPending' = IF c = "unpair" THEN unpairPending \cup {p}
                        ELSE unpairPending
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, ocred, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, reqClick, crashAfterReq,
                   revoked, badStart, badStrict, badUnpair, badAdmit, badGrant, badPair, wit>>

-----------------------------------------------------------------------------
(* The socket (office.ts onmessage): one frame per step, in order.         *)

FrameOk(p) == Free(p) /\ P[p].conn \in {"hello", "open", "unpairing"}
              /\ P[p].inbox # <<>>

\* A4: the head frame, or with FifoSocket off any frame.
FrameAt(p) == IF FifoSocket THEN {1} ELSE 1..Len(P[p].inbox)
Drop(s, i) == SubSeq(s, 1, i - 1) \o SubSeq(s, i + 1, Len(s))

HandleFrame(p) ==
    /\ FrameOk(p)
    /\ \E i \in FrameAt(p) :
       LET f == P[p].inbox[i]
           r == [P[p] EXCEPT !.inbox = Drop(@, i)]
       IN
       CASE f.k = "paired" ->
              \* hooks.paired writes office.json.
              /\ P' = [P EXCEPT ![p] = [r EXCEPT !.conn = "open",
                          !.letIn = TRUE, !.auth = [t |-> "cred", v |-> f.v]]]
              /\ configFile' = f.v
              /\ UNCHANGED <<cv, grantsFile, osock, memberAlways, unpairPending,
                             badAdmit, wit>>
         [] f.k = "ready" ->
              /\ P' = [P EXCEPT ![p] = [r EXCEPT !.conn = "open",
                                                 !.letIn = TRUE]]
              /\ UNCHANGED <<cv, configFile, grantsFile, osock, memberAlways,
                             unpairPending, badAdmit, wit>>
         [] f.k = "refused" ->
              \* hooks.refused (forgetPairing): grants.clear() on the
              \* companion's own store, which closes it; then rm
              \* office.json (Refused2); then stop("refused").
              /\ P' = [P EXCEPT ![p] = [r EXCEPT !.busy = "rf2",
                                                 !.refused = TRUE,
                                                 !.told = TRUE]]
              /\ grantsFile' = {}
              /\ UNCHANGED configFile
              /\ unpairPending' = unpairPending \cup {p}
              /\ wit' = wit \cup {"refused"}
              /\ UNCHANGED <<cv, osock, memberAlways, badAdmit>>
         [] f.k = "unpaired" ->
              /\ P' = [P EXCEPT ![p] = IF P[p].conn = "unpairing"
                                       THEN [Stopped(r) EXCEPT !.told = TRUE]
                                       ELSE r]
              /\ osock' = [osock EXCEPT ![p] = IF P[p].conn = "unpairing"
                                               THEN "closed" ELSE @]
              /\ UNCHANGED <<cv, configFile, grantsFile, memberAlways,
                             unpairPending, badAdmit, wit>>
         [] f.k = "close" ->
              \* onclose: an unpair waiting stops; else dial again.
              /\ P' = [P EXCEPT ![p] = IF P[p].conn = "unpairing"
                                       THEN Stopped(r)
                                       ELSE [r EXCEPT !.conn = "none",
                                                      !.inbox = <<>>]]
              /\ osock' = [osock EXCEPT ![p] = "closed"]
              /\ UNCHANGED <<cv, configFile, grantsFile, memberAlways,
                             unpairPending, badAdmit, wit>>
         [] f.k = "call" ->
              \* onCall: an update drains, or an unpair waits.
              /\ IF P[p].draining \/ P[p].conn = "unpairing"
                 THEN P' = [P EXCEPT ![p] = r]
                 ELSE P' = [P EXCEPT ![p] = [r EXCEPT !.cpc = "resolve",
                              !.capp = f.v.a, !.cn = f.v.n,
                              !.cAfter = reqHandled /\ ~crashAfterReq,
                              !.cAfterX = reqHandled]]
              /\ UNCHANGED <<cv, configFile, grantsFile, osock, memberAlways,
                             unpairPending, badAdmit, wit>>
         [] f.k = "promptAnswer" ->
              \* core.answerPrompt: taken once, only for the live card id of
              \* a prompt still shown; it closes the prompt window (the
              \* abort), and PromptThen settles it. Any other id is ignored.
              LET a == f.v.a
                  ok == /\ P[p].prm[a] = "shown"
                        /\ IF "anyId" \in CardBugs THEN TRUE
                           ELSE IF "noExpiry" \in CardBugs
                           THEN f.v.id \in P[p].cids[a]
                           ELSE f.v.id = P[p].cid[a] /\ f.v.id # 0
              IN /\ P' = [P EXCEPT ![p] = IF ok THEN [r EXCEPT !.prm[a] = f.v.ans]
                                         ELSE r]
                 \* CardShortLife: no answer is taken for a card of this
                 \* prompt that expired.
                 /\ cv' = IF ok
                          THEN [cv EXCEPT !.took = @ \cup {<<p, a>>},
                                  !.late = @ \/ (f.v.id \in P[p].cids[a]
                                                 /\ f.v.id # P[p].cid[a])]
                          ELSE cv
                 /\ UNCHANGED <<configFile, grantsFile, osock, memberAlways,
                                unpairPending, badAdmit, wit>>
    /\ UNCHANGED <<nProcs, lockFile, handover, installed, runEntry,
                   jobLoaded, jobProc, creds, nCreds, codeLive, nCodes,
                   ocred, outbox, nCalls, nLogins, nStarts, nChecks, nCrashes,
                   nUpdates, nRevokes, reqClick, reqHandled, crashAfterReq,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badGrant, badPair>>

\* The rest of hooks.refused, then stop("refused").
Refused2(p) ==
    /\ Alive(p) /\ P[p].busy = "rf2"
    /\ UNCHANGED grantsFile
    /\ \E fail \in MayFail(p, configFile # None) :
        /\ configFile' = IF fail THEN configFile ELSE None
        /\ IF Uncaught(fail)
           THEN ExitVars(p, FALSE)
           ELSE /\ P' = [P EXCEPT ![p] = [Stopped(Failed(@, fail)) EXCEPT
                              !.busy = "none", !.sess = {}, !.mem = {},
                              !.kept = fail]]
                /\ osock' = [osock EXCEPT ![p] = "closed"]
                /\ UNCHANGED unpairPending
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, installed, runEntry,
                   jobLoaded, jobProc, creds, nCreds, codeLive, nCodes,
                   ocred, outbox, nCalls, nLogins, nStarts, nChecks, nCrashes,
                   nUpdates, nRevokes, memberAlways, reqClick, reqHandled,
                   crashAfterReq, revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq,
                   badAdmit, badGrant, badPair, wit>>

\* The unpair's 5 s timer (office.ts unpair): the connection stops.
UnpairTimeout(p) ==
    /\ Free(p) /\ P[p].conn = "unpairing"
    /\ P' = [P EXCEPT ![p] = Stopped(@)]
    /\ osock' = [osock EXCEPT ![p] = "closed"]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

-----------------------------------------------------------------------------
(* One call (core.ts): resolve the window, decide, maybe prompt, act.     *)

\* After resolveWindow: decide on the store's grants now.
\* A new prompt, or a call that joins a shown prompt whose card expired,
\* opens a card (a new id) while the companion has ids left; the prompt
\* frame goes out only on a socket the office let in (sendPrompt).
CallDecide(p) ==
    /\ Free(p) /\ P[p].cpc = "resolve"
    /\ LET a == P[p].capp
           allowed == a \in P[p].sess \cup P[p].mem
           fresh == ~allowed /\ P[p].prm[a] = "none"
           needCard == /\ ~allowed /\ cv.nIds < MaxCards
                       /\ \/ fresh
                          \/ P[p].prm[a] = "shown" /\ P[p].cid[a] = 0
           inst == IF fresh /\ CardsOn THEN cv.nInst + 1 ELSE P[p].pn[a]
           id == cv.nIds + 1
       IN /\ P' = [P EXCEPT ![p].cpc = IF allowed THEN "act" ELSE "wait",
                         \* A call the office sent before the last unpair
                         \* request is in flight; A5 excuses only a grant
                         \* that a crashed unpair did not clear.
                         ![p].cok = a \in P[p].sess \/ a \in memberAlways
                                    \/ P[p].cn < reqN
                                    \/ a \in alwaysAtReq,
                         ![p].prm[a] = IF fresh THEN "shown" ELSE @,
                         ![p].pn[a] = inst,
                         ![p].cid[a] = IF needCard THEN id ELSE @,
                         ![p].cids[a] = IF needCard THEN @ \cup {id}
                                        ELSE @]
          /\ cv' = [cv EXCEPT !.nIds = IF needCard THEN id ELSE @,
                              !.nInst = IF fresh /\ CardsOn THEN inst ELSE @]
          /\ outbox' = IF needCard /\ P[p].conn = "open"
                       THEN [outbox EXCEPT ![p] = Append(@,
                               Frame("prompt", [id |-> id, a |-> a,
                                                inst |-> inst]))]
                       ELSE outbox
    /\ UNCHANGED <<nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* PROMPT_WAIT_MS passes: app_unanswered; the prompt stays.
\* A finished call leaves no trace in the record.
CallDone(r) == [r EXCEPT !.cpc = "none", !.capp = "none", !.cn = 0,
                         !.cok = TRUE, !.cAfter = FALSE, !.cAfterX = FALSE]

CallUnanswered(p) ==
    /\ Free(p) /\ P[p].cpc = "wait"
    /\ P' = [P EXCEPT ![p] = CallDone(@)]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* The prompt child ended: authorize's .then writes the grant
\* (GrantStore.allowAlways writes every key of the store's memory) and the
\* waiting call gets the answer. A store that a shutdown closed, or the
\* refused hook cleared, takes no grant.
\* The prompt settles once, at the computer or on the card: its card closes
\* (promptClosed, on a socket the office let in). CardOwn: an allow comes
\* from the member's answer to this prompt, at the computer or on one of
\* its cards.
PromptThen(p, a) ==
    /\ Free(p) /\ P[p].prm[a] \in PROMPT_ANSWERS
    /\ LET ans == P[p].prm[a]
           write == ~(P[p].stopping \/ P[p].refused)
           mem2 == IF ans = "always" /\ write THEN P[p].mem \cup {a}
                   ELSE P[p].mem
           sess2 == IF ans = "session" /\ write THEN P[p].sess \cup {a}
                    ELSE P[p].sess
           waiting == P[p].cpc = "wait" /\ P[p].capp = a
           r == [P[p] EXCEPT !.prm[a] = "none", !.mem = mem2, !.sess = sess2,
                             !.cid[a] = 0, !.cids[a] = {}]
       IN /\ P' = [P EXCEPT ![p] =
                     IF waiting /\ ans = "deny" THEN CallDone(r)
                     ELSE IF waiting THEN [r EXCEPT !.cpc = "act", !.cok = TRUE]
                     ELSE r]
          /\ grantsFile' = IF ans = "always" /\ write THEN mem2
                           ELSE grantsFile
          /\ cv' = [cv EXCEPT !.bad = @ \/ (CardsOn /\ ans # "deny"
                       /\ <<p, P[p].pn[a], ans>> \notin cv.answered)]
          /\ outbox' = IF P[p].cid[a] # 0 /\ P[p].conn = "open"
                       THEN [outbox EXCEPT ![p] = Append(@,
                               Frame("promptClosed", [id |-> P[p].cid[a]]))]
                       ELSE outbox
    /\ UNCHANGED <<nProcs, lockFile, handover, configFile, installed,
                   runEntry, jobLoaded, jobProc, creds, nCreds, codeLive,
                   nCodes, osock, ocred, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* The driver input. It reaches the app only while the driver runs.
CallAct(p) ==
    /\ Free(p) /\ P[p].cpc = "act"
    /\ P' = [P EXCEPT ![p] = CallDone(@)]
    /\ IF P[p].driver = "up"
       THEN /\ badGrant' = (badGrant \/ ~P[p].cok)
            /\ badAdmit' = (badAdmit \/ P[p].cAfter)
            /\ badStrict' = (badStrict \/ P[p].cAfterX)
            /\ wit' = (IF P[p].cok /\ P[p].capp \notin memberAlways
                       THEN wit \cup {"promptAct"} ELSE wit)
                      \cup (IF P[p].cok /\ <<p, P[p].capp>> \in cv.took
                            THEN {"cardAct"} ELSE {})
       ELSE UNCHANGED <<cv, badGrant, badAdmit, badStrict, badUnpair, reqN, alwaysAtReq, wit>>
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badPair>>
    /\ UNCHANGED <<cv, badUnpair, reqN, alwaysAtReq>>

-----------------------------------------------------------------------------
(* The shutdown (main.ts shutdown), one step per await.                   *)

Killed(r) == [r EXCEPT !.prm = [a \in Apps |-> IF @[a] = "shown" THEN "deny"
                                               ELSE @[a]]]

\* The end of the shutdown: exit 0, or first `await say(message)`, a
\* message box that stays until the member closes it.
\* r: the record of p with what its last file steps left.
ExitOrSay(p, r) ==
    IF r.msg
    THEN \* The lock is gone already: this process no longer holds it.
         /\ P' = [P EXCEPT ![p] = [Killed(r) EXCEPT !.tray = "none",
                                     !.clicks = {}, !.sd = "say",
                                     !.held = @ /\ P[p].sdKeep]]
         /\ UNCHANGED <<cv, osock, unpairPending>>
    ELSE ExitAs(p, r, TRUE)

\* `await connection.unpair()` settled (answer, close, timer, or not sent).
SdUnpw(p) ==
    /\ Free(p) /\ P[p].sd = "unpw" /\ P[p].conn # "unpairing"
    /\ P' = [P EXCEPT ![p] = [Stopped(@) EXCEPT !.sd = "drv",
                                                 !.msg = ~P[p].told,
                              !.busy = IF P[p].drvSet THEN "none" ELSE "drv0",
                              !.drvStop = P[p].drvSet]]
    /\ osock' = [osock EXCEPT ![p] = "closed"]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* `await live.driver.stop()` done; tray.close() starts: no new pick, and
\* the picks the helper printed are still handled (SdTray waits for them).
SdDrv(p) ==
    /\ Alive(p) /\ P[p].sd = "drv" /\ P[p].busy \in {"none", "drv0"}
    /\ P' = [P EXCEPT ![p].driver = IF P[p].drvSet THEN "down" ELSE @,
                      ![p].tray = IF @ = "up" THEN "draining" ELSE @,
                      ![p].sd = "tray", ![p].busy = "none"]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* The icon is gone. runner.killAll(): a prompt still shown dies (deny).
\* Unpair: uninstall() starts (forgetPairing: the clear first).
\* Else: rm the lock (not for an update) and exit 0.
SdTray(p) ==
    /\ Free(p) /\ P[p].sd = "tray" /\ P[p].clicks = {}
    /\ IF P[p].sdUnpair
       THEN /\ P' = [P EXCEPT ![p] = [Killed(@) EXCEPT !.tray = "none",
                                         !.sd = "u2", !.busy = "u2"]]
            /\ grantsFile' = {} /\ UNCHANGED configFile
            /\ UNCHANGED <<cv, lockFile, osock, unpairPending, badUnpair>>
            /\ UNCHANGED <<cv, reqN, alwaysAtReq>>
       ELSE /\ \E fail \in MayFail(p, ~P[p].sdKeep /\ lockFile = p) :
                 /\ lockFile' = IF P[p].sdKeep \/ fail THEN lockFile
                                ELSE None
                 /\ IF Uncaught(fail) THEN ExitVars(p, FALSE)
                    ELSE ExitOrSay(p, Marked(P[p], fail))
            \* An Unpair this process took ends with the credential kept:
            \* lost, unless its removal failed on the refused path and the
            \* office no longer accepts it.
            /\ badUnpair' = (badUnpair \/ (p \in unpairPending
                                 /\ configFile # None
                                 /\ ~(P[p].kept /\ configFile \notin creds)))
            /\ UNCHANGED <<cv, reqN, alwaysAtReq>>
            /\ UNCHANGED <<cv, configFile, grantsFile>>
    /\ UNCHANGED <<cv, nProcs, handover, installed, runEntry, jobLoaded,
                   jobProc, creds, nCreds, codeLive, nCodes, ocred, outbox,
                   nCalls, nLogins, nStarts, nChecks, nCrashes, nUpdates, nRevokes,
                   memberAlways, reqClick, reqHandled, crashAfterReq,
                   revoked, badStart, badStrict, badAdmit, badGrant, badPair, wit>>

\* The second file step of uninstall: rm office.json, and the store's
\* memory empties (the code's clear() empties it at the first step; the
\* closed store writes nothing in between).
SdU2(p) ==
    /\ Alive(p) /\ P[p].busy = "u2"
    /\ UNCHANGED grantsFile
    /\ \E fail \in MayFail(p, configFile # None) :
        /\ configFile' = IF fail THEN configFile ELSE None
        /\ IF Uncaught(fail)
           THEN ExitVars(p, FALSE)
           ELSE /\ P' = [P EXCEPT ![p] = [Failed(@, fail) EXCEPT
                              !.busy = "none", !.sd = "uninst",
                              !.mem = {}, !.sess = {}, !.kept = fail]]
                /\ UNCHANGED <<osock, unpairPending>>
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, installed, runEntry,
                   jobLoaded, jobProc, creds, nCreds, codeLive, nCodes,
                   ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* `await platform.uninstall()` done: no Run entry or plist. Then the lock
\* goes and the companion exits 0.
SdUninst(p) ==
    /\ Free(p) /\ P[p].sd = "uninst"
    /\ \E re \in MayFail(p, runEntry),
          lf \in MayFail(p, ~P[p].sdKeep /\ lockFile = p) :
        LET r == Outcome(Marked(Failed(P[p], re), lf))
        IN /\ r.fails <= MaxFails
           /\ runEntry' = re
           /\ lockFile' = IF P[p].sdKeep \/ lf \/ Uncaught(re) THEN lockFile
                          ELSE None
           /\ IF Uncaught(re \/ lf) THEN ExitVars(p, FALSE)
              ELSE ExitOrSay(p, r)
    /\ wit' = wit \cup {"unpairDone"}
                  \cup (IF SaysPaired(P[p]) THEN {"saysPaired"} ELSE {})
    /\ alwaysAtReq' = {}
    /\ UNCHANGED <<cv, nProcs, handover, configFile, grantsFile, installed,
                   jobLoaded, jobProc, creds, nCreds, codeLive, nCodes,
                   ocred, outbox, nCalls, nLogins, nStarts, nChecks, nCrashes,
                   nUpdates, nRevokes, memberAlways, reqClick, reqHandled,
                   crashAfterReq, revoked, badStart, badStrict, badUnpair, reqN, badAdmit, badGrant,
                   badPair>>

\* The member closes the message box: exit 0.
Say(p) ==
    /\ Free(p) /\ P[p].sd = "say"
    /\ ExitVars(p, TRUE)
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, revoked, badStart,
                   badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

-----------------------------------------------------------------------------
(* The update (update.ts attempt), one step per await.                    *)

\* check(): at connect, on outdated and daily; only the installed binary
\* of an older build. It does not look at `stopping`.
UpdStart(p) ==
    /\ UpdateOn /\ nUpdates < MaxUpdates
    /\ Free(p) /\ P[p].kind = "comp" /\ P[p].upd = "idle"
    /\ P[p].letIn /\ P[p].bin = "old" /\ P[p].auth.t = "cred"
    /\ nUpdates' = nUpdates + 1
    /\ P' = [P EXCEPT ![p].upd = "dl"]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* fetch, download and `--build` done (they need a valid credential), or
\* failed. Then drain(): new calls answer companion_updating.
UpdDownloaded(p) ==
    /\ Free(p) /\ P[p].upd = "dl"
    /\ IF P[p].auth.v \in creds
       THEN P' = [P EXCEPT ![p].upd = "drain", ![p].draining = TRUE]
       ELSE P' = [P EXCEPT ![p].upd = "idle"]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

UpdFail(p) ==
    /\ Free(p) /\ P[p].upd = "dl"
    /\ P' = [P EXCEPT ![p].upd = "idle"]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* The drain resolved (no call in flight): swap the binary, leave the
\* office, `await stopDriver()`.
UpdSwap(p) ==
    /\ Free(p) /\ P[p].upd = "drain" /\ P[p].cpc = "none"
    /\ installed' = "new"
    /\ P' = [P EXCEPT ![p] = [Stopped(@) EXCEPT !.upd = "sdrv"]]
    /\ osock' = [osock EXCEPT ![p] = "closed"]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   runEntry, jobLoaded, jobProc, creds, nCreds, codeLive,
                   nCodes, ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* The update closes the icon before it decides (no new pick), and handles
\* every pick the helper printed (update.ts closeTray).
UpdDriverStopped(p) ==
    /\ Free(p) /\ P[p].upd = "sdrv"
    /\ P' = [P EXCEPT ![p].driver = "down", ![p].upd = "trayc",
                      ![p].tray = IF @ = "up" THEN "draining" ELSE @]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* The helper has exited and its last picks are handled.
UpdTrayClosed(p) ==
    /\ Free(p) /\ P[p].upd = "trayc" /\ P[p].clicks = {}
    /\ P' = [P EXCEPT ![p].upd = "decide",
                      ![p].tray = IF @ = "draining" THEN "none" ELSE @]
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

\* writeHandover, spawn, exit(). Out of process ids the spawn is skipped
\* (a model bound).
Spawn(p) ==
            /\ handover' = p
            /\ LET r == Shutdown([P[p] EXCEPT !.upd = "done",
                                         !.busy = "none"],
                                 FALSE, FALSE, TRUE)
                   child == IF Win THEN WdRec(installed, p)
                            ELSE [Blank EXCEPT !.kind = "script",
                                    !.alive = TRUE, !.main = "swait",
                                    !.other = p, !.updOf = p]
               IN IF CanSpawn
                  THEN /\ nProcs' = NewId
                       /\ P' = [P EXCEPT ![p] = r, ![NewId] = child]
                  ELSE /\ P' = [P EXCEPT ![p] = r]
                       /\ UNCHANGED nProcs
            /\ UNCHANGED wit

\* One sync step: stopped() check, writeHandover, spawn (Windows: the
\* blocking spawnSync of Start-Process, which starts a new watchdog; Mac:
\* the detached restart script), exit(): shutdown({keepLock}) sets
\* `stopping`. The icon is gone (UpdTrayClosed), so no pick comes during
\* spawnSync.
UpdDecide(p) ==
    /\ Free(p) /\ P[p].upd = "decide"
    /\ IF P[p].stopping
       THEN /\ P' = [P EXCEPT ![p].upd = "done"]
            /\ wit' = wit \cup {"stopInUpdate"}
            /\ UNCHANGED <<cv, nProcs, handover>>
       ELSE IF ~ClickAtAwait
       THEN \* Ablation of A3: a pick may run inside this sync step.
            /\ P' = [P EXCEPT ![p].upd = "spawn", ![p].busy = "spawn"]
            /\ UNCHANGED <<cv, nProcs, handover, wit>>
       ELSE Spawn(p)
    /\ UNCHANGED <<cv, lockFile, configFile, grantsFile, installed, runEntry,
                   jobLoaded, jobProc, creds, nCreds, codeLive, nCodes,
                   osock, ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair>>

UpdSpawn(p) ==
    /\ Alive(p) /\ P[p].busy = "spawn"
    /\ Spawn(p)
    /\ UNCHANGED <<cv, lockFile, configFile, grantsFile, installed, runEntry,
                   jobLoaded, jobProc, creds, nCreds, codeLive, nCodes,
                   osock, ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair>>


-----------------------------------------------------------------------------
(* The Windows watchdog (supervise.ts) and launchd (Mac).                  *)

\* The watchdog starts its companion child.
WdStart(w) ==
    /\ Alive(w) /\ P[w].kind = "wd" /\ P[w].main = "wstart"
    /\ IF CanSpawn
       THEN /\ nProcs' = NewId
            /\ P' = [P EXCEPT ![w].main = "wwait", ![w].other = NewId,
                              ![NewId] = CompRec(P[w].bin, FALSE,
                                                 P[w].updOf)]
            /\ UNCHANGED osock
       ELSE \* Out of process ids: a model bound, not a behavior.
            /\ ExitVars(w, TRUE)
            /\ UNCHANGED nProcs
    /\ UNCHANGED <<cv, lockFile, handover, configFile, grantsFile, installed,
                   runEntry, jobLoaded, jobProc, creds, nCreds, codeLive,
                   nCodes, ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq,
                   badAdmit, badGrant, badPair, wit, unpairPending>>

\* The child exited: 0 ends the watchdog; else it starts the child again
\* (from the path process.execPath names after an update's rename: the old
\* or the new binary, UNCHECKED).
WdChildExit(w) ==
    /\ Alive(w) /\ P[w].kind = "wd" /\ P[w].main = "wwait"
    /\ ~Alive(P[w].other)
    /\ IF P[P[w].other].code = "zero"
       THEN /\ ExitVars(w, TRUE)
            /\ UNCHANGED wit
       ELSE /\ \E b \in {P[w].bin, installed} :
                 P' = [P EXCEPT ![w].main = "wstart", ![w].bin = b]
            /\ wit' = wit \cup {"wdRestart"}
            /\ UNCHANGED <<cv, osock, unpairPending>>
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq,
                   badAdmit, badGrant, badPair>>

\* launchd: KeepAlive (SuccessfulExit false) starts the job again after a
\* non-zero exit; after an exit 0 the job stays loaded and stopped.
LaunchdExit ==
    /\ Mac /\ jobProc # None /\ ~Alive(jobProc)
    /\ IF P[jobProc].code = "nonzero" /\ CanSpawn
       THEN /\ nProcs' = NewId
            /\ P' = [P EXCEPT ![NewId] = CompRec(installed, TRUE, None)]
            /\ jobProc' = NewId
            /\ wit' = wit \cup {"launchdRestart"}
       ELSE /\ jobProc' = None
            /\ UNCHANGED <<cv, nProcs, P, wit>>
    /\ UNCHANGED <<cv, lockFile, handover, configFile, grantsFile, installed,
                   runEntry, jobLoaded, creds, nCreds, codeLive, nCodes,
                   osock, ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair>>

\* The Mac restart script: waits until the old pid exits (at most 30 s, a
\* free choice), then kickstart (a loaded job that runs: nothing, A7),
\* else bootstrap (no job loaded), else the binary itself.
ScriptRun(s) ==
    /\ Alive(s) /\ P[s].kind = "script" /\ P[s].main = "swait"
    \* The old pid exited, or the 30 s limit passed (any time).
    /\ LET start == IF jobLoaded THEN jobProc = None \/ ~Alive(jobProc)
                    ELSE runEntry
           bare == ~jobLoaded /\ ~runEntry
       IN IF (start \/ bare) /\ CanSpawn
          THEN /\ nProcs' = NewId
               /\ P' = [P EXCEPT ![s] = ExitRec(@, TRUE),
                                 ![NewId] = CompRec(installed, ~bare,
                                                    P[s].other)]
               /\ jobProc' = IF bare THEN jobProc ELSE NewId
               /\ jobLoaded' = (jobLoaded \/ ~bare)
          ELSE /\ P' = [P EXCEPT ![s] = ExitRec(@, TRUE)]
               /\ UNCHANGED <<cv, nProcs, jobProc, jobLoaded>>
    /\ UNCHANGED <<cv, lockFile, handover, configFile, grantsFile, installed,
                   runEntry, creds, nCreds, codeLive, nCodes, osock, ocred,
                   outbox, nCalls, nLogins, nStarts, nChecks, nCrashes, nUpdates,
                   nRevokes, memberAlways, reqClick, reqHandled,
                   crashAfterReq, unpairPending, revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq,
                   badAdmit, badGrant, badPair, wit>>

-----------------------------------------------------------------------------
(* `--unpair` (main.ts): a fresh GrantStore clear, rm office.json, the    *)
(* Run entry; then "This computer is unpaired". The lock first.            *)

Cli1(p) ==
    /\ Alive(p) /\ P[p].kind = "cli" /\ P[p].main = "c1"
    /\ IF lockFile # None /\ Alive(lockFile)
       THEN \* "A companion runs: unpair it from its menu." No request.
            /\ ExitVars(p, TRUE)
            /\ UNCHANGED <<cv, lockFile, reqClick, reqHandled, memberAlways,
                           wit, reqN, alwaysAtReq>>
       ELSE /\ P' = [P EXCEPT ![p].main = "c2"]
            /\ lockFile' = p
            /\ reqClick' = TRUE /\ reqHandled' = TRUE
            /\ memberAlways' = {}
            /\ reqN' = reqN + 1
            /\ UNCHANGED alwaysAtReq
            /\ unpairPending' = unpairPending \cup {p}
            /\ wit' = wit \cup {"cliUnpair"}
            /\ UNCHANGED osock
    /\ UNCHANGED <<cv, nProcs, handover, configFile, grantsFile, installed,
                   runEntry, jobLoaded, jobProc, creds, nCreds, codeLive,
                   nCodes, ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, crashAfterReq, revoked,
                   badStart, badStrict, badUnpair, badAdmit, badGrant, badPair>>

Cli2(p) ==
    /\ Alive(p) /\ P[p].kind = "cli" /\ P[p].main \in {"c2", "c3"}
    /\ LET first == P[p].main = "c2"
       IN \E fail \in MayFail(p, ~first /\ configFile # None) :
          /\ IF first THEN grantsFile' = {} /\ UNCHANGED configFile
             ELSE /\ configFile' = IF fail THEN configFile ELSE None
                  /\ UNCHANGED grantsFile
          /\ IF Uncaught(fail)
             THEN ExitVars(p, FALSE)
             ELSE /\ P' = [P EXCEPT ![p] = [Failed(@, fail) EXCEPT
                               !.main = IF first THEN "c3" ELSE "c4",
                               !.kept = fail]]
                  /\ UNCHANGED <<osock, unpairPending>>
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, installed, runEntry,
                   jobLoaded, jobProc, creds, nCreds, codeLive, nCodes,
                   ocred, outbox, nCalls, nLogins, nStarts, nChecks,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair, wit>>

Cli4(p) ==
    /\ Alive(p) /\ P[p].kind = "cli" /\ P[p].main = "c4"
    /\ \E re \in MayFail(p, runEntry), lf \in MayFail(p, lockFile = p) :
        LET r == Outcome(Marked(Failed(P[p], re), lf))
        IN /\ r.fails <= MaxFails
           /\ runEntry' = re
           /\ lockFile' = IF lockFile = p /\ ~lf /\ ~Uncaught(re) THEN None
                          ELSE lockFile
           /\ IF Uncaught(re \/ lf) THEN ExitVars(p, FALSE)
              ELSE ExitAs(p, r, TRUE)
    /\ UNCHANGED <<cv, nProcs, handover, configFile, grantsFile, installed,
                   jobLoaded, jobProc, creds, nCreds, codeLive, nCodes,
                   ocred, outbox, nCalls, nLogins, nStarts, nChecks, nCrashes,
                   nUpdates, nRevokes, memberAlways, reqClick, reqHandled,
                   crashAfterReq, revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant,
                   badPair, wit>>

-----------------------------------------------------------------------------
(* Faults *)

\* A companion dies with a non-zero exit at any line: an uncaught error, a
\* kill (End task, Force Quit). Its prompt and tray helpers go with it.
Crash(p) ==
    /\ nCrashes < MaxCrashes
    /\ Comp(p)
    /\ nCrashes' = nCrashes + 1
    /\ crashAfterReq' = (crashAfterReq \/ reqClick)
    /\ ExitVars(p, FALSE)
    \* An Unpair it took did not finish: the grants it meant to clear stay.
    /\ alwaysAtReq' = IF p \in unpairPending
                     THEN alwaysAtReq \cup P[p].reqAlways ELSE alwaysAtReq
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, revoked, badStart, badStrict, badUnpair, reqN, badAdmit, badGrant,
                   badPair, wit>>

\* Windows: the watchdog dies, and its child with it (libuv starts each child
\* in a kill-on-close job): a kill of both, a WSL restart that ends what WSL
\* interop started, a crash of the watchdog itself. Neither logs, and
\* nothing restarts them but the scheduled task (TaskCheck).
KillTree(w) ==
    /\ KillTreeOn /\ nCrashes < MaxCrashes
    /\ Alive(w) /\ P[w].kind = "wd"
    /\ nCrashes' = nCrashes + 1
    /\ LET c == P[w].other
           child == c # None /\ Alive(c)
       IN /\ crashAfterReq' = (crashAfterReq \/ reqClick)
          /\ P' = [q \in Procs |->
                     IF q = w \/ (child /\ q = c)
                     THEN ExitRec(P[q], FALSE) ELSE P[q]]
          /\ osock' = [q \in Procs |->
                         IF (q = w \/ (child /\ q = c)) /\ osock[q] # "none"
                         THEN "closed" ELSE osock[q]]
          /\ unpairPending' = unpairPending \ {w, c}
          /\ alwaysAtReq' = IF child /\ c \in unpairPending
                            THEN alwaysAtReq \cup P[c].reqAlways
                            ELSE alwaysAtReq
    /\ UNCHANGED <<cv, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, ocred, outbox, nCalls, nLogins,
                   nStarts, nChecks, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, revoked, badStart, badStrict, badUnpair, reqN,
                   badAdmit, badGrant, badPair, wit>>

\* Windows: the scheduled task's check (main.ts, a `--restart` start), every
\* few minutes while the member is signed in. On a paired computer whose
\* last run ended with no stop (lock.ts endedWithoutStop: companion.pid
\* names a pid that does not run, and no fresh hand-over names it), it runs
\* as a watchdog; else it exits and changes nothing (no step here). The
\* task lives and goes with the Run entry (platform.ts install and
\* uninstall). Its file reads are one step (A13). Freshness is untimed, as
\* in takeLock (A6).
TaskCheck ==
    /\ Win /\ runEntry /\ nChecks < MaxChecks
    /\ configFile # None
    /\ lockFile # None /\ ~Alive(lockFile) /\ ~P[lockFile].marked
    /\ \E fresh \in BOOLEAN : ~(fresh /\ handover = lockFile)
    /\ CanSpawn
    /\ nChecks' = nChecks + 1
    /\ nProcs' = NewId
    /\ P' = [P EXCEPT ![NewId] = WdRec(installed, None)]
    /\ wit' = wit \cup {"taskRestart"}
    /\ UNCHANGED <<cv, lockFile, handover, configFile, grantsFile, installed,
                   runEntry, jobLoaded, jobProc, creds, nCreds, codeLive,
                   nCodes, osock, ocred, outbox, nCalls, nLogins, nStarts,
                   nCrashes, nUpdates, nRevokes, memberAlways, reqClick,
                   reqHandled, crashAfterReq, unpairPending, revoked,
                   badStart, badStrict, badUnpair, reqN, alwaysAtReq,
                   badAdmit, badGrant, badPair>>

\* The same check when STOPPED_FILE names the dead pid of companion.pid: a
\* stop on purpose, so it starts nothing.
TaskCheckStopped ==
    /\ Win /\ runEntry /\ nChecks < MaxChecks
    /\ configFile # None
    /\ lockFile # None /\ ~Alive(lockFile) /\ P[lockFile].marked
    /\ nChecks' = nChecks + 1
    /\ wit' = wit \cup {"stopKept"}
    /\ UNCHANGED <<cv, P, nProcs, lockFile, handover, configFile, grantsFile,
                   installed, runEntry, jobLoaded, jobProc, creds, nCreds,
                   codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
                   nStarts, nCrashes, nUpdates, nRevokes, memberAlways,
                   reqClick, reqHandled, crashAfterReq, unpairPending,
                   revoked, badStart, badStrict, badUnpair, reqN, alwaysAtReq,
                   badAdmit, badGrant, badPair>>

-----------------------------------------------------------------------------

\* Nothing runs, and the bounded member steps are used up.
Done ==
    /\ \A p \in Procs : ~Alive(p)
    /\ nLogins = MaxLogins + 1 \/ ~runEntry \/ ~CanSpawn
    /\ UNCHANGED vars

Next ==
    \/ Login \/ MemberStart \/ IssueCode \/ ExpireCode \/ CliStart
    \/ TaskCheck \/ TaskCheckStopped
    \/ \E c \in creds : Revoke(c)
    \/ \E c \in cv.cards, ans \in PROMPT_ANSWERS : CardTap(c, ans)
    \/ \E p \in Procs :
        \/ \E c \in Picks : Click(p, c) \/ HandleClick(p, c)
        \/ \E a \in Apps, ans \in PROMPT_ANSWERS : Answer(p, a, ans)
        \/ \E a \in Apps : OfficeCall(p, a) \/ PromptThen(p, a)
                           \/ CardExpire(p, a) \/ CardResend(p, a)
        \/ OfficePrompt(p)
        \/ OfficeHello(p) \/ OfficeUnpair(p)
        \/ Lk1(p) \/ LkWait(p) \/ LkRm(p) \/ LkX(p)
        \/ LkFail(p) \/ Setup(p) \/ PairDialog(p) \/ Install(p)
        \/ Ensure(p) \/ DriverUp(p) \/ DriverUpConnect(p) \/ Redial(p) \/ MainDone(p)
        \/ HandleFrame(p) \/ Refused2(p) \/ UnpairTimeout(p)
        \/ CallDecide(p) \/ CallUnanswered(p) \/ CallAct(p)
        \/ SdUnpw(p) \/ SdDrv(p) \/ SdTray(p) \/ SdU2(p) \/ SdUninst(p)
        \/ Say(p)
        \/ UpdStart(p) \/ UpdDownloaded(p) \/ UpdFail(p) \/ UpdSwap(p)
        \/ UpdDriverStopped(p) \/ UpdTrayClosed(p) \/ UpdDecide(p)
        \/ UpdSpawn(p)
        \/ WdStart(p) \/ WdChildExit(p) \/ ScriptRun(p)
        \/ Cli1(p) \/ Cli2(p) \/ Cli4(p)
        \/ Crash(p) \/ KillTree(p)
    \/ LaunchdExit
    \/ Done

Spec == Init /\ [][Next]_vars

\* The property models leave the witnesses out of the state.
NoWitView == <<P, nProcs, lockFile, handover, configFile, grantsFile,
               installed, runEntry, jobLoaded, jobProc, creds, nCreds,
               codeLive, nCodes, osock, ocred, outbox, nCalls, nLogins,
               nStarts, nChecks, nCrashes, nUpdates, nRevokes, memberAlways,
               reqClick, reqHandled, crashAfterReq, unpairPending, revoked,
               badStart, badStrict, badUnpair, reqN, alwaysAtReq, badAdmit, badGrant, badPair,
               cv>>

-----------------------------------------------------------------------------
(* Properties *)

\* An agent acts on an app only with a grant of the member: one it gave
\* this process at its prompt, or an "Always allow" it chose after its
\* last unpair request.
GrantedOnly == ~badGrant

\* No call admitted after a handled Stop, Unpair or --unpair acts, no
\* companion connects with a credential after a click, until the member
\* starts it again or signs in, and an Unpair is never lost: it ends with
\* the credential kept only when its removal failed (UnpairTold holds what
\* the member reads then); a crash after the request is excused (A5).
StopWins == ~badAdmit /\ ~badStart /\ ~badUnpair

\* StopWins with no excuse for a crash (the ablation of A5).
StopWinsStrict == ~badStrict

\* No grant outlives its pairing: with no credential saved and no unpair
\* under way, grants.json holds only "Always allow" choices made after the
\* last unpair request. A crash before the credential goes leaves the
\* computer paired with its grants: the unpair did not happen.
AlwaysEndsAtUnpair ==
    (configFile = None /\ unpairPending = {})
        => grantsFile \subseteq memberAlways

\* An Unpair that leaves a credential the office still accepts tells the
\* member that this computer is still paired, and never says so after the
\* office refused it.
UnpairTold == \A p \in Procs : ~P[p].lied

\* The prompt card: an allow comes from the member's answer to that very
\* prompt, at the computer or on one of its cards (never an answer to an
\* earlier prompt of the app), and no answer is taken on a card after it
\* expired.
CardOwn == ~cv.bad
CardShortLife == ~cv.late

\* At most one companion holds the lock (took it in takeLock, not exited).
OneCompanion ==
    Cardinality({p \in Procs : Comp(p) /\ P[p].held}) <= 1

\* The office: no revoked credential is let in, a replaced entry had no
\* live socket.
PairingRules == ~badPair

\* Frames of the socket the protocol does not type as FRAME_KINDS: the
\* hello and its answers, and the close of the socket.
OtherFrames == {"hello", "paired", "ready", "close"}

TypeOK ==
    /\ \A p \in Procs : P[p].kind \in Kinds
    /\ \A p \in Procs :
         /\ \A i \in 1..Len(P[p].inbox) :
              P[p].inbox[i].k \in FRAME_KINDS \cup OtherFrames
         /\ \A i \in 1..Len(outbox[p]) :
              outbox[p][i].k \in FRAME_KINDS \cup OtherFrames
    /\ lockFile \in {None} \cup Procs
    /\ grantsFile \subseteq Apps

\* Witnesses: each must be reachable (check.sh expects it violated).
W(name) == name \notin wit
W_Updated == ~\E p \in Procs : Comp(p) /\ P[p].held /\ P[p].bin = "new"
W_StopInUpdate == W("stopInUpdate")
W_Replaced == W("replaced")
W_PromptAct == W("promptAct")
W_CardAct == W("cardAct")
W_WdRestart == W("wdRestart")
W_TaskRestart == W("taskRestart")
W_LaunchdRestart == W("launchdRestart")
W_Refused == W("refused")
W_CliUnpair == W("cliUnpair")
W_UnpairDone == W("unpairDone")
W_SaysPaired == W("saysPaired")
W_StopKept == W("stopKept")
=============================================================================
