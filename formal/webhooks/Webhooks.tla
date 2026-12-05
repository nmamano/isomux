------------------------------ MODULE Webhooks ------------------------------
(***************************************************************************)
(* Webhooks: registration, the target checks, delivery (signature, the     *)
(* dedup window, the target agent and its room) and the owner and maker    *)
(* changes. See formal/webhooks/README.md.                                 *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

\* BEGIN CONFORMANCE
\* Who may do what with a hook owned by the member "owner" (a member who is
\* not an office owner). Principals: "owner"; "officeOwner" (an office owner
\* who is not the owner); "otherMember" (a member who is neither);
\* "makerStandard" and "makerChat" (the agent that made the hook, managed by
\* the owner, at Standard and at chat); "ownerAgent" (another agent of the
\* owner, at Standard); "otherAgent" (an agent of otherMember, at Standard);
\* "officeOwnerAgent" (an agent at Standard of an office owner who is not
\* the owner); "tokenArea" and "tokenNoArea" (an API token of the owner with
\* and without the webhooks area). Operations: "createSecret" (may create a hook, and so
\* gets its secret in the answer), "readSecret", "rotateSecret", "update",
\* "delete".
WHO_MAY == {
  <<"owner", "createSecret">>, <<"officeOwner", "createSecret">>,
  <<"otherMember", "createSecret">>, <<"makerStandard", "createSecret">>,
  <<"ownerAgent", "createSecret">>, <<"otherAgent", "createSecret">>,
  <<"tokenArea", "createSecret">>, <<"officeOwnerAgent", "createSecret">>,
  <<"owner", "readSecret">>, <<"officeOwner", "readSecret">>,
  <<"owner", "rotateSecret">>, <<"officeOwner", "rotateSecret">>,
  <<"makerStandard", "rotateSecret">>,
  <<"owner", "update">>, <<"officeOwner", "update">>,
  <<"makerStandard", "update">>, <<"ownerAgent", "update">>,
  <<"tokenArea", "update">>, <<"officeOwnerAgent", "update">>,
  <<"owner", "delete">>, <<"officeOwner", "delete">>,
  <<"makerStandard", "delete">>, <<"ownerAgent", "delete">>,
  <<"tokenArea", "delete">>, <<"officeOwnerAgent", "delete">>
}
\* The row outcomes a later copy of the same body may retry
\* (server/webhooks/deliveries.ts).
RETRYABLE == {"dispatch_limited", "target_unavailable"}
\* Every final row outcome.
OUTCOMES == {"ping", "bad_payload", "no_match", "dispatch_limited",
             "target_unavailable", "dispatched"}
\* END CONFORMANCE

MayDo(principal, op) == <<principal, op>> \in WHO_MAY
Retryable(outcome) == outcome \in RETRYABLE
Final == OUTCOMES \ RETRYABLE


CONSTANTS
    Bugs,          \* defects put back (README "Mutants")
    KnownGaps,     \* gaps the board tracks; a property excuses only these
    Limits,        \* documented limits switched on: "window", "crash"
    RightsLevel,   \* "member" or "principal" (README "Rights")
    MaxGen,        \* rotates per hook
    MaxSent,       \* signed requests on the wire
    MaxSteps,      \* office changes per behaviour
    Families,      \* which office changes a model runs (README "Models")
    NProcs,        \* deliveries in flight at once
    NBodies        \* distinct bodies a sender signs

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps
Limit(l) == l \in Limits
Fam(f) == f \in Families

\* ---------------------------------------------------------------------------
\* The office. mO and mB are office owners, mA a member with a grant on r1.
\* mO is the oldest owner: the heir of a deleted member. a1 (mA's) sits in
\* r1, a2 (mB's) in r2. Job j1 is mA's, j2 is mO's. t1 is an API token of
\* mA with the webhooks area. One hook slot h, created at most once.
Members == {"mO", "mA", "mB"}
Heir == "mO"
Rooms == {"r1", "r2"}
Agents == {"a1", "a2"}
Jobs == {"j1", "j2"}
Tokens == {"t1"}
TokenUser == [t \in Tokens |-> "mA"]
Hooks == {"h"}
Bodies == IF NBodies = 1 THEN {"b1"} ELSE {"b1", "b2"}
Procs == 1..NProcs
Principals == Members \cup Agents \cup Tokens
CutKeys == {<<k, e>> : k \in Hooks \X Bodies, e \in 0..1}
Targets == {<<"agent", a>> : a \in Agents} \cup {<<"job", j>> : j \in Jobs}
NoOne == "none"

VARIABLES
    role,       \* member -> "owner" | "member" | "gone"
    grants,     \* member -> rooms a plain member reaches
    agentRoom,  \* agent -> room, or "none" once deleted
    manager,    \* agent -> member
    access,     \* agent -> "standard" | "chat"
    tokenOk,    \* token -> live and holds the webhooks area
    jobOwner,   \* job -> member
    hook,       \* the hook record
    holds,      \* <<principal, hook, gen, how>>: who knows which secret
    sent,       \* the signed requests; anyone may send one again
    proc,       \* the in-flight deliveries
    log,        \* <<hook, body>> -> row: "none", "pending" or an outcome
    epoch,      \* <<hook, body>> -> how often its row left the window
    excused,    \* <<hook, body>> -> a dispatch of it was once cut before its
                \* row write (sticky; only the ablation ReplayOnceSticky reads it)
    cuts,       \* <<<<hook, body>>, epoch>> -> dispatches of it cut before their
                \* row write in that window
    msgs,       \* what deliveries made happen, with what held at that step
    delPhase,   \* member -> "none" | "off" | "transfer" | "pass"
    delIds,     \* member -> the hooks they owned when their delete began
    steps

vars == <<role, grants, agentRoom, manager, access, tokenOk, jobOwner, hook,
          holds, sent, proc, log, epoch, excused, cuts, msgs, delPhase,
          delIds, steps>>

Live(m) == role[m] # "gone"
IsOwner(m) == role[m] = "owner"
Alive(a) == agentRoom[a] # NoOne

\* The rooms a member reaches: every room for an office owner, the grants
\* for a member (TargetReachDeps.accessibleRoomIdsFor).
RoomsOf(m) == IF IsOwner(m) THEN Rooms ELSE IF Live(m) THEN grants[m] ELSE {}

\* ownerReachesAgent: the owner exists, the agent is live, the owner reaches
\* its room.
OwnerReaches(m, a) == Live(m) /\ Alive(a) /\ agentRoom[a] \in RoomsOf(m)

\* ownerMayRunCronjob: the owner exists and is an office owner or owns the job.
OwnerMayRun(m, j) == Live(m) /\ (IsOwner(m) \/ jobOwner[j] = m)

TargetOk(m, t) ==
  IF t[1] = "agent" THEN OwnerReaches(m, t[2]) ELSE OwnerMayRun(m, t[2])

\* ---------------------------------------------------------------------------
\* Who may do what (the route guards, as the conformance block copies them).
\* The role of a principal towards the hook, in WHO_MAY's words, or "none".
RoleOf(p) ==
  IF p \in Members THEN
    IF ~Live(p) THEN NoOne
    ELSE IF hook.owner = p THEN "owner"
    ELSE IF IsOwner(p) THEN "officeOwner"
    ELSE "otherMember"
  ELSE IF p \in Agents THEN
    IF ~Alive(p) THEN NoOne
    ELSE IF manager[p] = hook.owner /\ Live(hook.owner) THEN
      IF hook.maker = p
      THEN (IF access[p] = "standard" THEN "makerStandard" ELSE "makerChat")
      ELSE (IF access[p] = "standard" THEN "ownerAgent" ELSE NoOne)
    ELSE IF access[p] # "standard" THEN NoOne
    ELSE IF Live(manager[p]) /\ IsOwner(manager[p]) THEN "officeOwnerAgent"
    ELSE "otherAgent"
  ELSE \* a token
    IF tokenOk[p] /\ Live(TokenUser[p]) /\ TokenUser[p] = hook.owner
    THEN "tokenArea"
    ELSE IF Live(TokenUser[p]) THEN "tokenNoArea" ELSE NoOne

May(p, op) == hook.exists /\ MayDo(RoleOf(p), op)

\* The member a principal acts for.
ActsFor(p) ==
  IF p \in Members THEN p
  ELSE IF p \in Agents THEN manager[p] ELSE TokenUser[p]

\* A principal holds rights on the hook while it may read or rotate its
\* secret, or change it. At "member" level an agent (also a killed one) or
\* a token that acts for the live owner holds the owner's rights: the hook
\* belongs to the user and outlives the agent that made it
\* (handlers/webhooks.ts [ownership]).
PrincipalRights(p) ==
  \E op \in {"readSecret", "rotateSecret", "update"} : May(p, op)
HasRights(p) ==
  \/ PrincipalRights(p)
  \/ /\ RightsLevel = "member"
     /\ p \notin Members
     /\ hook.exists /\ Live(hook.owner) /\ ActsFor(p) = hook.owner

\* The role a creator takes towards the hook it creates.
CreatorRole(p) ==
  IF p \in Members THEN (IF Live(p) THEN "owner" ELSE NoOne)
  ELSE IF p \in Agents THEN
    IF ~Alive(p) THEN NoOne
    ELSE IF access[p] = "standard" THEN "makerStandard" ELSE "makerChat"
  ELSE IF tokenOk[p] /\ Live(TokenUser[p]) THEN "tokenArea" ELSE "tokenNoArea"

NoReq == [body |-> "none", gen |-> 0, signer |-> NoOne, how |-> "none",
          rights |-> FALSE]
IdleProc == [pc |-> "idle", req |-> NoReq, seen |-> 0, row |-> "none",
             current |-> FALSE, agent |-> NoOne, retry |-> FALSE]

\* ---------------------------------------------------------------------------
Init ==
  /\ role = [m \in Members |-> IF m = "mA" THEN "member" ELSE "owner"]
  /\ grants = [m \in Members |-> IF m = "mA" THEN {"r1"} ELSE {}]
  /\ agentRoom = [a \in Agents |-> IF a = "a1" THEN "r1" ELSE "r2"]
  /\ manager = [a \in Agents |-> IF a = "a1" THEN "mA" ELSE "mB"]
  /\ access = [a \in Agents |-> "standard"]
  /\ tokenOk = [t \in Tokens |-> TRUE]
  /\ jobOwner = [j \in Jobs |-> IF j = "j1" THEN "mA" ELSE "mO"]
  /\ hook = [exists |-> FALSE, made |-> FALSE, owner |-> NoOne,
             maker |-> NoOne, target |-> <<"agent", "a1">>, enabled |-> FALSE,
             gen |-> 0]
  /\ holds = {}
  /\ sent = {}
  /\ proc = [i \in Procs |-> IdleProc]
  /\ log = [k \in Hooks \X Bodies |-> "none"]
  /\ epoch = [k \in Hooks \X Bodies |-> 0]
  /\ excused = [k \in Hooks \X Bodies |-> FALSE]
  /\ cuts = [x \in CutKeys |-> 0]
  /\ msgs = {}
  /\ delPhase = [m \in Members |-> "none"]
  /\ delIds = [m \in Members |-> {}]
  /\ steps = 0

Office == steps' = steps + 1
Deliveries == UNCHANGED <<proc, log, epoch, excused, cuts, msgs, sent>>

\* --- the hook routes ---------------------------------------------------------

\* webhooks.create with webhookTargetAllowed: the owner (the caller's user)
\* reaches the target. The creator gets the secret in the answer.
Create(p, t) ==
  /\ ~hook.made
  /\ MayDo(CreatorRole(p), "createSecret")
  /\ TargetOk(ActsFor(p), t)
  /\ hook' = [exists |-> TRUE, made |-> TRUE, owner |-> ActsFor(p),
              maker |-> IF p \in Agents THEN p ELSE NoOne, target |-> t,
              enabled |-> TRUE, gen |-> 0]
  /\ holds' = holds \cup {<<p, "h", 0, "create">>}
  /\ Office
  /\ UNCHANGED <<role, grants, agentRoom, manager, access, tokenOk, jobOwner,
                 delPhase, delIds>>
  /\ Deliveries

\* webhooks.update: the precondition judges the whole merged record, with
\* the hook owner's reach.
Update(p, t, en) ==
  /\ May(p, "update")
  /\ <<t, en>> # <<hook.target, hook.enabled>>
  /\ TargetOk(hook.owner, t)
  /\ hook' = [hook EXCEPT !.target = t, !.enabled = en]
  /\ Office
  /\ UNCHANGED <<role, grants, agentRoom, manager, access, tokenOk, jobOwner,
                 holds, delPhase, delIds>>
  /\ Deliveries

Delete(p) ==
  /\ May(p, "delete")
  /\ hook' = [hook EXCEPT !.exists = FALSE, !.enabled = FALSE]
  /\ Office
  /\ UNCHANGED <<role, grants, agentRoom, manager, access, tokenOk, jobOwner,
                 holds, delPhase, delIds>>
  /\ Deliveries

ReadSecret(p) ==
  /\ May(p, "readSecret")
  /\ holds' = holds \cup
       {<<p, "h", hook.gen, IF RoleOf(p) = "owner" THEN "own" ELSE "officeRead">>}
  /\ Office
  /\ UNCHANGED <<role, grants, agentRoom, manager, access, tokenOk, jobOwner,
                 hook, delPhase, delIds>>
  /\ Deliveries

Rotate(p) ==
  /\ May(p, "rotateSecret")
  /\ hook.gen < MaxGen
  /\ hook' = [hook EXCEPT !.gen = hook.gen + 1]
  /\ holds' = holds \cup
       {<<p, "h", hook.gen + 1,
          IF RoleOf(p) = "officeOwner" THEN "officeRead" ELSE "own">>}
  /\ Office
  /\ UNCHANGED <<role, grants, agentRoom, manager, access, tokenOk, jobOwner,
                 delPhase, delIds>>
  /\ Deliveries

\* --- office changes ----------------------------------------------------------

Unchanged6 == UNCHANGED <<hook, holds, delPhase, delIds>>

SetGrant(r, on) ==
  /\ (r \in grants["mA"]) # on
  /\ Live("mA")
  /\ grants' = [grants EXCEPT !["mA"] = IF on THEN @ \cup {r} ELSE @ \ {r}]
  /\ Office
  /\ UNCHANGED <<role, agentRoom, manager, access, tokenOk, jobOwner>>
  /\ Unchanged6 /\ Deliveries

\* An office owner other than the heir becomes a member (owner edits role).
Demote ==
  /\ role["mB"] = "owner" /\ delPhase["mB"] = "none"
  /\ role' = [role EXCEPT !["mB"] = "member"]
  /\ Office
  /\ UNCHANGED <<grants, agentRoom, manager, access, tokenOk, jobOwner>>
  /\ Unchanged6 /\ Deliveries

MoveAgent(a, r) ==
  /\ Alive(a) /\ agentRoom[a] # r
  /\ agentRoom' = [agentRoom EXCEPT ![a] = r]
  /\ Office
  /\ UNCHANGED <<role, grants, manager, access, tokenOk, jobOwner>>
  /\ Unchanged6 /\ Deliveries

KillAgent(a) ==
  /\ Alive(a)
  /\ agentRoom' = [agentRoom EXCEPT ![a] = NoOne]
  /\ Office
  /\ UNCHANGED <<role, grants, manager, access, tokenOk, jobOwner>>
  /\ Unchanged6 /\ Deliveries

SetAccess(a, s) ==
  /\ Alive(a) /\ access[a] # s
  /\ access' = [access EXCEPT ![a] = s]
  /\ Office
  /\ UNCHANGED <<role, grants, agentRoom, manager, tokenOk, jobOwner>>
  /\ Unchanged6 /\ Deliveries

RevokeToken(t) ==
  /\ tokenOk[t]
  /\ tokenOk' = [tokenOk EXCEPT ![t] = FALSE]
  /\ Office
  /\ UNCHANGED <<role, grants, agentRoom, manager, access, jobOwner>>
  /\ Unchanged6 /\ Deliveries

\* madeRecordsMove (isomux-office.ts): the hook the agent made that its old
\* manager still owns moves with a new secret (Bug "noRotateOnMove": without).
MoveMadeHook(a, from, to) ==
  IF hook.exists /\ hook.maker = a /\ hook.owner = from
  THEN [hook EXCEPT !.owner = to,
                    !.gen = IF Bug("noRotateOnMove") THEN @ ELSE @ + 1]
  ELSE hook

\* transferAgentManager: a live agent gets a new manager.
SetManager(a, to) ==
  /\ Alive(a) /\ Live(to) /\ manager[a] # to
  /\ delPhase[manager[a]] = "none" /\ delPhase[to] = "none"
  /\ manager' = [manager EXCEPT ![a] = to]
  /\ hook' = MoveMadeHook(a, manager[a], to)
  /\ Office
  /\ UNCHANGED <<role, grants, agentRoom, access, tokenOk, jobOwner, holds,
                 delPhase, delIds>>
  /\ Deliveries

\* A member delete (office-users-routes.ts), as the steps it awaits between.
\* "off": turnOffMemberRecords on the hooks they own now.
DelStart(m) ==
  /\ m # Heir /\ Live(m) /\ delPhase[m] = "none"
  /\ \A n \in Members : delPhase[n] = "none"
  /\ delIds' = [delIds EXCEPT ![m] = IF hook.exists /\ hook.owner = m
                                      THEN {"h"} ELSE {}]
  /\ hook' = IF hook.exists /\ hook.owner = m
             THEN [hook EXCEPT !.enabled = FALSE] ELSE hook
  /\ delPhase' = [delPhase EXCEPT ![m] = "transfer"]
  /\ Office
  /\ UNCHANGED <<role, grants, agentRoom, manager, access, tokenOk, jobOwner,
                 holds>>
  /\ Deliveries

\* One agent of the member passes to the heir (transferAgentManager).
DelTransfer(m, a) ==
  /\ delPhase[m] = "transfer"
  /\ manager[a] = m /\ Alive(a)
  /\ manager' = [manager EXCEPT ![a] = Heir]
  /\ hook' = MoveMadeHook(a, m, Heir)
  /\ Office
  /\ UNCHANGED <<role, grants, agentRoom, access, tokenOk, jobOwner, holds,
                 delPhase, delIds>>
  /\ Deliveries

\* passMemberRecordsToHeir: each hook of delIds and each hook still theirs
\* turns off, gets a new secret (Bug "noRotateAtPass": without) and, when
\* still theirs, a new owner; their jobs pass too. Then the record goes,
\* and the killed agents they managed pass to the heir.
DelPass(m) ==
  /\ delPhase[m] = "transfer"
  /\ \A a \in Agents : Alive(a) => manager[a] # m
  /\ LET passes == hook.exists /\ ("h" \in delIds[m] \/ hook.owner = m)
     IN hook' = IF passes
                THEN [hook EXCEPT !.enabled = FALSE,
                        !.gen = IF Bug("noRotateAtPass") THEN @ ELSE @ + 1,
                        !.owner = IF @ = m THEN Heir ELSE @]
                ELSE hook
  /\ jobOwner' = [j \in Jobs |-> IF jobOwner[j] = m THEN Heir ELSE jobOwner[j]]
  /\ manager' = [a \in Agents |-> IF manager[a] = m THEN Heir ELSE manager[a]]
  /\ role' = [role EXCEPT ![m] = "gone"]
  /\ delPhase' = [delPhase EXCEPT ![m] = "none"]
  /\ Office
  /\ UNCHANGED <<grants, agentRoom, access, tokenOk, holds, delIds>>
  /\ Deliveries

\* --- the wire ----------------------------------------------------------------

\* A holder signs a body with a secret it knows. The request records whether
\* the signer held rights on the hook when it signed, and how it got the
\* secret.
Sign(p, g, how, b) ==
  /\ <<p, "h", g, how>> \in holds
  /\ Cardinality(sent) < MaxSent
  /\ LET r == [body |-> b, gen |-> g, signer |-> p, how |-> how,
               rights |-> HasRights(p)]
     IN /\ r \notin sent
        /\ sent' = sent \cup {r}
  /\ UNCHANGED <<role, grants, agentRoom, manager, access, tokenOk, jobOwner,
                 hook, holds, proc, log, epoch, excused, cuts, msgs, delPhase,
                 delIds, steps>>

Idle(i) == proc' = [proc EXCEPT ![i] = IdleProc]
NoWorld == UNCHANGED <<role, grants, agentRoom, manager, access, tokenOk,
                       jobOwner, hook, holds, sent, delPhase, delIds, steps>>

\* A request arrives: a sender's first copy or anybody's replay of it.
\* Stages 1 to 3: the hook exists, is on and has a secret; the secret is read
\* here (seen) and again after the body read.
Arrive(i, r) ==
  /\ proc[i].pc = "idle"
  /\ r \in sent
  /\ hook.exists /\ hook.enabled
  /\ proc' = [proc EXCEPT ![i] = [IdleProc EXCEPT !.pc = "read", !.req = r,
                                                  !.seen = hook.gen]]
  /\ UNCHANGED <<log, epoch, excused, cuts, msgs>>
  /\ NoWorld

\* What a dispatch did, and what held at that step.
Stamp(r, cur, retry, kind, dest) ==
  [n |-> Cardinality(msgs) + 1,
   key |-> <<"h", r.body>>, epoch |-> epoch[<<"h", r.body>>], kind |-> kind,
   dest |-> dest, mark |-> IF Bug("markOwner") THEN "owner" ELSE "webhook",
   target |-> hook.exists /\ hook.enabled /\ hook.target = <<kind, dest>>,
   owner |-> TargetOk(hook.owner, <<kind, dest>>),
   alive |-> kind = "agent" => Alive(dest),
   current |-> cur, retry |-> retry,
   signer |-> r.signer, how |-> r.how, signedWithRights |-> r.rights,
   strict |-> HasRights(r.signer) \/ r.gen = hook.gen,
   excused |-> excused[<<"h", r.body>>]]

\* Stages 8 to 12 on a claimed row, in the same step as the claim (no await
\* from the re-read after the body to here). Ping, a bad payload and no
\* match end the row; a limited dispatch ends it retryable. A job target starts at once; an agent target
\* is checked (Bug "noReachCheck": not; a guard the properties do not need),
\* then the enqueue waits on prepareAgent.
Dispatch(i, r, cur, retry) ==
  LET k == <<"h", r.body>>
      settle(o) == /\ log' = [log EXCEPT ![k] = o]
                   /\ Idle(i)
                   /\ UNCHANGED msgs
  IN
  \/ \E o \in {"ping", "no_match", "dispatch_limited"} : settle(o)
  \/ /\ hook.target[1] = "job"
     /\ IF OwnerMayRun(hook.owner, hook.target[2]) \/ Bug("noRunCheck")
        THEN /\ msgs' = msgs \cup {Stamp(r, cur, retry, "job", hook.target[2])}
             /\ log' = [log EXCEPT ![k] = "pending"]
             /\ proc' = [proc EXCEPT ![i] = [IdleProc EXCEPT !.pc = "settle",
                                                             !.req = r]]
        ELSE settle("target_unavailable")
  \/ /\ hook.target[1] = "agent"
     /\ IF OwnerReaches(hook.owner, hook.target[2]) \/ Bug("noReachCheck")
        THEN /\ log' = [log EXCEPT ![k] = "pending"]
             /\ proc' = [proc EXCEPT ![i] = [IdleProc EXCEPT !.pc = "prepare",
                           !.req = r, !.current = cur, !.retry = retry,
                           !.agent = hook.target[2]]]
             /\ UNCHANGED msgs
        ELSE settle("target_unavailable")

\* The rows a claim takes: none yet, or retryable (Bug "dispatchedRetryable":
\* a dispatched row too).
Takes(row) ==
  \/ row = "none"
  \/ Retryable(row)
  \/ Bug("dispatchedRetryable") /\ row = "dispatched"

\* After the body read (an await): stages 1 and 3 again on the current hook
\* (Bug "noReread": the secret read before the await, and no new look at
\* the hook), stage 6 the signature, stage 7 the claim, one synchronous step
\* (Bug "splitClaim": the lookup and the append are two steps), then the
\* dispatch.
Claim(i) ==
  /\ proc[i].pc = "read"
  /\ LET r == proc[i].req
         g == IF Bug("noReread") THEN proc[i].seen ELSE hook.gen
         alive == Bug("noReread") \/ (hook.exists /\ hook.enabled)
         k == <<"h", r.body>>
         cur == r.gen = hook.gen
     IN IF ~alive \/ r.gen # g
        THEN Idle(i) /\ UNCHANGED <<log, msgs>>
        ELSE IF Bug("splitClaim")
        THEN /\ proc' = [proc EXCEPT ![i].pc = "looked", ![i].row = log[k],
                                     ![i].current = cur]
             /\ UNCHANGED <<log, msgs>>
        ELSE IF Takes(log[k])
        THEN Dispatch(i, r, cur, log[k] # "none")
        ELSE Idle(i) /\ UNCHANGED <<log, msgs>>
  /\ UNCHANGED <<epoch, excused, cuts>>
  /\ NoWorld

\* Bug "splitClaim": the append, on the row the lookup saw, then the
\* dispatch.
ClaimAppend(i) ==
  /\ proc[i].pc = "looked"
  /\ IF Takes(proc[i].row)
     THEN Dispatch(i, proc[i].req, proc[i].current, proc[i].row # "none")
     ELSE Idle(i) /\ UNCHANGED <<log, msgs>>
  /\ UNCHANGED <<epoch, excused, cuts>>
  /\ NoWorld

\* After prepareAgent: the current hook is on, still names the agent, and
\* its current owner reaches it (Bug "noRecheck": none of this); the queue
\* may still refuse (stopped, full).
Enqueue(i) ==
  /\ proc[i].pc = "prepare"
  /\ LET a == proc[i].agent
         r == proc[i].req
         ok == hook.exists /\ hook.enabled /\ hook.target = <<"agent", a>>
               /\ OwnerReaches(hook.owner, a)
     IN \/ /\ ok \/ Bug("noRecheck")
           /\ Alive(a)
           /\ msgs' = msgs \cup {Stamp(r, proc[i].current, proc[i].retry,
                                       "agent", a)}
           /\ proc' = [proc EXCEPT ![i].pc = "settle"]
           /\ UNCHANGED log
        \/ /\ log' = [log EXCEPT ![<<"h", r.body>>] = "target_unavailable"]
           /\ Idle(i)
           /\ UNCHANGED msgs
  /\ UNCHANGED <<epoch, excused, cuts>>
  /\ NoWorld

\* Stage 13, the row write after the enqueue or the run start. Synchronous
\* with it in the code; a step of its own so that a crash can fall between
\* (Limit "crash").
SettleDispatched(i) ==
  /\ proc[i].pc = "settle"
  /\ log' = [log EXCEPT ![<<"h", proc[i].req.body>>] = "dispatched"]
  /\ Idle(i)
  /\ UNCHANGED <<epoch, excused, cuts, msgs>>
  /\ NoWorld

\* A restart: in-flight deliveries end; at boot each pending row becomes
\* target_unavailable "server restarted" (Bug "restartAll": every row; Bug
\* "rearmAfterCut": also the dispatched row of a body that was cut before).
\* Each dispatch whose row write the restart cut counts on its body's window.
Crash ==
  /\ Limit("crash")
  /\ \E i \in Procs : proc[i].pc # "idle"
  /\ LET cut(k) == {i \in Procs : proc[i].pc = "settle" /\
                                  <<"h", proc[i].req.body>> = k}
     IN /\ excused' = [k \in Hooks \X Bodies |-> excused[k] \/ cut(k) # {}]
        /\ cuts' = [x \in CutKeys |->
                     cuts[x] + IF epoch[x[1]] = x[2]
                               THEN Cardinality(cut(x[1])) ELSE 0]
  /\ log' = [k \in Hooks \X Bodies |->
               IF \/ log[k] = "pending"
                  \/ Bug("restartAll") /\ log[k] # "none"
                  \/ Bug("rearmAfterCut") /\ log[k] = "dispatched" /\ excused[k]
               THEN "target_unavailable" ELSE log[k]]
  /\ proc' = [i \in Procs |-> IdleProc]
  /\ UNCHANGED <<epoch, msgs>>
  /\ NoWorld

\* A row leaves the dedup window (24 hours or 500 rows): its body counts as
\* new again (Limit "window").
Expire(b) ==
  /\ Limit("window")
  /\ log[<<"h", b>>] \notin {"none", "pending"}
  /\ epoch[<<"h", b>>] < 1
  /\ log' = [log EXCEPT ![<<"h", b>>] = "none"]
  /\ epoch' = [epoch EXCEPT ![<<"h", b>>] = @ + 1]
  /\ UNCHANGED <<proc, excused, cuts, msgs>>
  /\ NoWorld

Next ==
  \/ \E p \in Principals, t \in Targets : Create(p, t)
  \/ Fam("edit") /\ \E p \in Principals, t \in Targets, en \in BOOLEAN :
       Update(p, t, en)
  \/ Fam("edit") /\ \E p \in Principals : Delete(p)
  \/ Fam("secret") /\ \E p \in Principals : ReadSecret(p) \/ Rotate(p)
  \/ Fam("rooms") /\ \E r \in Rooms : SetGrant(r, TRUE) \/ SetGrant(r, FALSE)
  \/ Fam("rooms") /\ \E a \in Agents : KillAgent(a) \/ \E r \in Rooms : MoveAgent(a, r)
  \/ Fam("roles") /\ Demote
  \/ Fam("access") /\ \E a \in Agents, s \in {"standard", "chat"} : SetAccess(a, s)
  \/ Fam("access") /\ \E t \in Tokens : RevokeToken(t)
  \/ Fam("manager") /\ \E a \in Agents, m \in Members : SetManager(a, m)
  \/ Fam("delete") /\ \E m \in Members : DelStart(m) \/ DelPass(m)
       \/ \E a \in Agents : DelTransfer(m, a)
  \/ \E x \in holds, b \in Bodies : Sign(x[1], x[3], x[4], b)
  \/ \E i \in Procs, r \in sent : Arrive(i, r)
  \/ \E i \in Procs : Claim(i) \/ ClaimAppend(i) \/ Enqueue(i)
       \/ SettleDispatched(i)
  \/ Crash
  \/ \E b \in Bodies : Expire(b)

Spec == Init /\ [][Next]_vars

\* Each stamp is its own element (field n), so a restart that lets a body
\* run again adds one: at most 3 runs keep the restart models finite.
StateBound == steps <= MaxSteps /\ Cardinality(msgs) <= 3

\* ---------------------------------------------------------------------------
\* Properties.

TypeOK ==
  /\ role \in [Members -> {"owner", "member", "gone"}]
  /\ hook.gen \in Nat
  /\ \A x \in holds : x[1] \in Principals

\* A delivery reaches only the hook's target of that moment, while the hook
\* exists and is on.
OnlyCurrentTarget == \A m \in msgs : m.target

\* The hook owner's rights at that step: they reach the agent's room, or may
\* run the job.
OwnerRightsAtDispatch == \A m \in msgs : m.owner

\* What a delivery enqueues carries the webhook mark, never the owner's.
MarkedOutside == \A m \in msgs : m.mark = "webhook"

\* A deleted agent gets nothing.
NoDeadTarget == \A m \in msgs : m.alive

\* A dispatch only from a request signed with the secret current at the
\* signature check.
NoForgedRun == \A m \in msgs : m.current

\* No dispatch from a request signed by a principal after it lost its
\* rights on the hook. Gap "officeReadKept": an office owner read the
\* secret, then stopped being one.
NoFormerHolder ==
  \A m \in msgs :
    \/ m.signedWithRights
    \/ Gap("officeReadKept") /\ m.how = "officeRead"

\* At the enqueue or the run start, the signer still holds rights, or the
\* secret it signed with is still current. Gap "prepareRotate": the secret
\* was current at the signature check and changed during prepareAgent (no
\* new look at the secret after it). The excuse is exact: a run start has no
\* await after the signature check, so only an agent dispatch can see the
\* secret change, and only during prepareAgent.
NoFormerHolderStrict ==
  \A m \in msgs :
    \/ m.strict
    \/ Gap("prepareRotate") /\ m.kind = "agent" /\ m.current

\* In one window a body dispatches at most once, plus once for each of its
\* dispatches in that window that a restart cut before its row write.
Dispatches(k, e) == Cardinality({m \in msgs : m.key = k /\ m.epoch = e})
ReplayOnce == \A x \in CutKeys : Dispatches(x[1], x[2]) <= 1 + cuts[x]

\* The same across windows: Limit "window" breaks it (a body counts as new
\* once its row left the window; neither scheme signs a timestamp).
ReplayEver ==
  \A k \in Hooks \X Bodies :
    Cardinality({m \in msgs : m.key = k}) <= 1 + cuts[<<k, 0>>] + cuts[<<k, 1>>]

\* The ablation: an excuse that, once a body was cut, covers every later
\* dispatch of it. It cannot see Bug "rearmAfterCut" (check.sh runs it
\* green); ReplayOnce does.
ReplayOnceSticky ==
  \A m1, m2 \in msgs :
    (m1 # m2 /\ m1.key = m2.key /\ m1.epoch = m2.epoch) =>
      (m1.excused \/ m2.excused)

\* Witnesses: each must be reachable (check.sh expects each violated).
W_AgentDispatch == ~\E m \in msgs : m.kind = "agent"
W_JobDispatch == ~\E m \in msgs : m.kind = "job"
W_Retry == ~\E m \in msgs : m.retry
W_DelPass == ~(hook.exists /\ hook.owner = Heir /\ role["mA"] = "gone")
W_OfficeRead == ~\E x \in holds : x[4] = "officeRead"
W_CutRedispatch == ~\E x \in CutKeys : cuts[x] > 0 /\ Dispatches(x[1], x[2]) = 2

=============================================================================
