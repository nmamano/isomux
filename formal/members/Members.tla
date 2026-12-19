------------------------------ MODULE Members ------------------------------
(***************************************************************************)
(* Members, their sign-in links and the Enterprise Contract seat count:    *)
(* member create, delete and restore, owners made later, link mint,        *)
(* revoke, extend and accept, and the serial seat chain against the seat   *)
(* service. See formal/members/README.md.                                  *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, Sequences

\* BEGIN CONFORMANCE
\* The guard of each modelled route (server/routes/table.ts, the second
\* argument of cap()).
ROUTE_GUARDS == {
  <<"users.create", "or(officeOwner,ownerProxyMemberCreate)">>,
  <<"users.update", "or(selfOrOwner,proxyMemberRename)">>,
  <<"users.delete", "selfOrOwner">>,
  <<"users.restore", "officeOwner">>,
  <<"invites.mint", "officeOwner">>,
  <<"invites.mintRecovery", "officeOwner">>,
  <<"invites.mintSelf", "authenticated">>,
  <<"invites.revoke", "authenticated">>,
  <<"invites.extend", "officeOwner">>,
  <<"office.enterprise.setEnabled", "officeSettingsOwner">>,
  <<"office.enterprise.setSecret", "officeSettingsOwner">>,
  <<"office.enterprise.check", "officeSettingsOwner">>
}
\* The seat service's refusals (SEAT_REFUSALS) and the HTTP status of each
\* (REFUSAL_BY_STATUS). Any other status, a 3xx or no answer in time is
\* "unreachable".
SEAT_REFUSALS == {"bad_request", "bad_secret", "not_signed", "seats_full",
  "rate_limited"}
REFUSAL_BY_STATUS == {
  <<400, "bad_request">>, <<401, "bad_secret">>, <<403, "not_signed">>,
  <<409, "seats_full">>, <<429, "rate_limited">>
}
\* The refusals that mark the stored secret as a problem (note()).
SECRET_PROBLEMS == {"bad_secret", "not_signed"}
\* The link kinds of the code (INVITE_KINDS) and the ones this model has.
\* email and confirm are formal/sign-in/email.spthy's.
INVITE_KINDS == {"owner", "self", "email", "confirm"}
MODELED_KINDS == {"owner", "self"}
\* What takeSeat does for each case: <<case, "call" or "noCall" (a seat
\* call is made), "add" or "noAdd" (add runs)>>. "ok", each refusal and
\* "unreachable" are the answers of the call on a connected box with its
\* secret; "noSecret": accepted, the secret file is gone; "locked": on, no
\* secret accepted yet; "off": the box is off. The call carries add=true and
\* the member count read when it is sent, plus 1.
TAKESEAT == {
  <<"ok", "call", "add">>, <<"unreachable", "call", "add">>,
  <<"bad_request", "call", "noAdd">>, <<"bad_secret", "call", "noAdd">>,
  <<"not_signed", "call", "noAdd">>, <<"seats_full", "call", "noAdd">>,
  <<"rate_limited", "call", "noAdd">>,
  <<"noSecret", "noCall", "add">>, <<"locked", "noCall", "noAdd">>,
  <<"off", "noCall", "add">>
}
\* The call each seat step sends: <<step, members, add>>. "count" is the
\* office's member count read when the call is SENT (not when the step is
\* queued), "countPlus1" that count plus 1, "zero" 0. "uncheck" is the call
\* of setEnabled(off).
SEAT_CALLS == {
  <<"takeSeat", "countPlus1", "true">>, <<"release", "count", "false">>,
  <<"checkIn", "count", "false">>, <<"paste", "count", "false">>,
  <<"uncheck", "zero", "false">>
}
\* The box states in which each step sends its call: <<step, state>>.
\* "connected": on, a secret accepted, the secret file there; "noSecret":
\* on, accepted, the secret file gone; "locked": on, no secret accepted yet;
\* "off". In any other pair the step sends nothing.
STEP_CALLS_IN == {
  <<"takeSeat", "connected">>, <<"release", "connected">>,
  <<"checkIn", "connected">>, <<"uncheck", "connected">>,
  <<"paste", "connected">>, <<"paste", "noSecret">>, <<"paste", "locked">>
}
\* The answers to the uncheck call after which the box is off with no
\* secret: every answer (a failed uncheck still turns the box off).
UNCHECK_ENDS_OFF == {"ok", "refused", "unreachable"}
\* The answers to a members-0 call on an old secret (the uncheck, the
\* paste's call to the old account, a retry at a check-in) after which the
\* office keeps that secret and sends 0 again at the next check-in. Every
\* other answer ("ok", "bad_secret", "not_signed", "bad_request") ends it.
LEAVING_KEEPS == {"unreachable", "rate_limited"}
\* The box states in which an ok paste of another account's secret then
\* sends members 0 with the old secret.
PASTE_ZEROES_OLD_IN == {"connected"}
\* END CONFORMANCE

CONSTANTS
  M,            \* member ids (a name and its record id are one value here)
  OwnersInit,   \* the owner records at Init
  MembersInit,  \* the member records at Init
  SignedInit,   \* the members with a live browser session at Init
  RemovedInit,  \* the members in Removed members at Init
  ArchOwners,   \* the removed members archived as owners (else members)
  LegacyMember, \* names with a legacy new-member row (role member) at Init
  LegacyOwner,  \* names with a legacy new-member row (role owner) at Init
  BootstrapFor, \* names a bootstrap row at Init would make the owner
  Accounts,     \* the Enterprise accounts a secret can belong to
  BoxInit,      \* "off", "locked" (on, no secret accepted) or "on"
  AcctInit,     \* the account of the accepted secret, or "none"
  SeatsInit,    \* N of each account at Init
  OthersMax,    \* most members the other offices of an account report
  SeatsMax,     \* largest N IT sets
  Families,     \* the step families this model runs (below)
  Bugs,         \* defects put back (mutants)
  KnownGaps,    \* the gaps this model excuses (README "Findings")
  Watch,        \* the branch a witness watches, or "none"
  MaxSteps, MaxLinks, MaxReqs, MaxChain

None == "none"
Roles == {"owner", "member"}

\* Families: "links" (mint, revoke, extend, expire, accept, sign-out, admin
\* revoke), "roles" (promote, demote), "create", "restore", "delete",
\* "legacy" (legacy and bootstrap rows, the setup claim), "box" (Settings:
\* on, off, paste), "env" (the other offices, N, IT's remove, the hourly
\* check-in, a lost secret file), "outage" (a call may be unreachable),
\* "refusals" (a call may be refused: bad secret, not signed, rate limit),
\* "writeFails" (the link write of a delete or a restore may fail).
On(f) == f \in Families

VARIABLES
  role,       \* [M -> Roles \cup {None}]: the live record of each member
  signedIn,   \* members with a live browser session
  removed,    \* members in Removed members
  arch,       \* [M -> Roles]: the role each archive holds
  links,      \* the link rows: [id, m, k, r, st, gen, short]
  dead,       \* ghost: ids of rows a revoke, a replace or an accept ended
  delGen,     \* ghost: [M -> Nat], the deletes of each member so far
  reqs,       \* [1..MaxReqs -> request]
  nextReq, nextId,
  chain,      \* the serial seat chain: a sequence of items
  box, acct, secretHeld,
  rec,        \* [Accounts -> -1..]: this office's count on each account
  seats,      \* [Accounts -> Nat]: N
  others,     \* [Accounts -> Nat]: the other offices' members
  lastOk,     \* the last seat call was answered ok
  noSecretGap, \* ghost: an add or a release ran with no secret since then
  itGap,      \* ghost: [Accounts -> BOOLEAN], IT removed the office since
  strand,     \* ghost: [Accounts -> cause], why a count stayed there
  leaving,    \* the accounts of the old secrets the office keeps to send
              \* members 0 again (secrets/enterprise-seats-leaving.json)
  hist,       \* forbidden events: [p, cause]
  seen,       \* the watched branch ran
  steps

vars == <<role, signedIn, removed, arch, links, dead, delGen, reqs, nextReq,
          nextId, chain, box, acct, secretHeld, rec, seats, others, lastOk,
          noSecretGap, itGap, strand, leaving, hist, seen, steps>>

Live(m) == role[m] # None
Owners == {m \in M : role[m] = "owner"}
HasOwner == Owners # {}
Count == Cardinality({m \in M : Live(m)})
OwnerSession(c) == c \in signedIn /\ role[c] = "owner"
Max(a, b) == IF a > b THEN a ELSE b
Ev(p, cause) == [p |-> p, cause |-> cause, op |-> None]
EvOp(p, cause, op) == [p |-> p, cause |-> cause, op |-> op]
Mark(t) == seen' = (seen \/ t = Watch)
Step == steps < MaxSteps /\ steps' = steps + 1

Free == [op |-> None, c |-> None, via |-> None, m |-> None, r |-> None,
         pc |-> None, sent |-> 0, cnt0 |-> 0, w |-> 0]
Active == {i \in 1..MaxReqs : reqs[i].pc # None}
Item(k, i, a) == [k |-> k, rid |-> i, a |-> a]
Idle == chain = <<>>

\* The head of the chain makes no call now, so it runs in microtasks only,
\* before any other request, timer or answer: a takeSeat that has not sent
\* its call (the count is read at once), a release, check-in or uncheck with
\* no connected secret (a check-in also with no old secret to retry),
\* setEnabled(true), and a paste while the box is off.
FastHead ==
  /\ chain # <<>>
  /\ LET h == Head(chain)
     IN CASE h.k = "seat" -> reqs[h.rid].pc = "wait"
          [] h.k \in {"release", "checkIn", "off"} ->
               /\ ~(box = "on" /\ secretHeld)
               /\ h.k = "checkIn" => leaving = {}
          [] h.k = "on" -> TRUE
          [] h.k = "paste" -> box = "off"
          [] OTHER -> FALSE
\* A step that is not a chain step waits for a fast head.
Ext == Step /\ ~FastHead

\* ---------------------------------------------------------------------------
\* The rules at the write.

\* users.create: an owner's session (any role), or an owner's proxy (a
\* privileged agent or an API token of an owner: role member only).
CreateAllowed(c, via, r) ==
  IF via = "session" THEN OwnerSession(c)
  ELSE role[c] = "owner" /\ r = "member"
\* users.restore: an owner's session.
RestoreAllowed(c) == OwnerSession(c)
\* users.delete: the member itself, or an owner's session (not self).
DeleteAllowed(c, m) ==
  c \in signedIn /\ Live(c) /\ (c = m \/ role[c] = "owner")
\* The route's check of a delete (selfOrOwner, userDeleteNotSelfOwner,
\* userDeleteNotLastOwner), at the start and again at the removal.
DeleteGuard(c, m) ==
  /\ c \in signedIn /\ Live(c)
  /\ IF c = m THEN role[c] = "member" ELSE role[c] = "owner"
  /\ ~(role[m] = "owner" /\ Owners = {m})

Allowed(q) ==
  CASE q.op = "create" -> CreateAllowed(q.c, q.via, q.r)
    [] q.op = "restore" -> RestoreAllowed(q.c)
    [] OTHER -> TRUE

\* The route's check run again at the write (stillAllowed): the same guard
\* as at the start, so a guard defect (proxyOwner) passes here too.
WriteAllowed(q) ==
  CASE q.op = "create" ->
         \/ CreateAllowed(q.c, q.via, q.r)
         \/ "proxyOwner" \in Bugs /\ q.via = "agent" /\ role[q.c] = "owner"
    [] q.op = "restore" -> RestoreAllowed(q.c)
    [] OTHER -> TRUE
\* A create or restore whose caller lost the right refuses at the write
\* (task 14968e3e); the bug staleCaller puts the missing check back.
Stale(q) == ~WriteAllowed(q) /\ "staleCaller" \notin Bugs
StaleMark(q) ==
  CASE q.op = "create" -> "createStale"
    [] q.op = "restore" -> "restoreStale"
    [] OTHER -> None
\* The mark of a step that runs DoAdd: its own, or the refusal's.
AddMark(q, t) ==
  seen' = (seen \/ t = Watch \/ (Stale(q) /\ StaleMark(q) = Watch))

\* The role the add makes.
NewRole(q) ==
  CASE q.op = "create" -> q.r
    [] q.op = "restore" -> arch[q.m]
    [] OTHER -> (CHOOSE w \in links : w.id = q.w).r

RowLive(id) == \E w \in links : w.id = id /\ w.st = "live"

\* Whether the add's own write succeeds (createMember, restoreUserRecord,
\* acceptInvite on a legacy row): the name is free, a removed name is
\* reserved.
AddOk(q) ==
  CASE q.op = "create" -> ~Live(q.m) /\ q.m \notin removed
    [] q.op = "restore" -> ~Live(q.m) /\ q.m \in removed
    [] OTHER -> RowLive(q.w) /\ ~Live(q.m) /\ q.m \notin removed

AddEvents(q) ==
  IF AddOk(q) /\ ~Stale(q) /\ q.op \in {"create", "restore"} /\ ~Allowed(q)
  THEN {EvOp("AddByLiveCaller", None, q.op)} \cup
       (IF NewRole(q) = "owner" THEN {EvOp("OwnerByRules", None, q.op)}
        ELSE {})
  ELSE {}

\* The add itself. `ch` is the chain after the step: the caller pops the
\* head (or had none); a failed or refused write enqueues the release.
DoAdd(q, i, ch, extra) ==
  /\ IF AddOk(q) /\ ~Stale(q)
     THEN /\ role' = [role EXCEPT ![q.m] = NewRole(q)]
          /\ removed' = removed \ {q.m}
          /\ signedIn' = IF q.op = "legacy" THEN signedIn \cup {q.m}
                         ELSE signedIn
          /\ links' = IF q.op = "legacy"
                      THEN {IF w.id = q.w THEN [w EXCEPT !.st = "consumed"]
                            ELSE w : w \in links}
                      ELSE links
          /\ dead' = IF q.op = "legacy" THEN dead \cup {q.w} ELSE dead
          /\ chain' = ch
     ELSE /\ UNCHANGED <<role, removed, signedIn, links, dead>>
          /\ chain' = IF "noRelease" \in Bugs THEN ch
                      ELSE Append(ch, Item("release", 0, None))
  /\ hist' = hist \cup AddEvents(q) \cup extra
  /\ reqs' = [reqs EXCEPT ![i] = Free]

\* ---------------------------------------------------------------------------
LegacySet == {<<n, "legacy", "member">> : n \in LegacyMember}
             \cup {<<n, "legacy", "owner">> : n \in LegacyOwner}
             \cup {<<n, "bootstrap", "owner">> : n \in BootstrapFor}
LegacyList == CHOOSE s \in [1..Cardinality(LegacySet) -> LegacySet] :
                \A i, j \in DOMAIN s : i # j => s[i] # s[j]
InitRole == [m \in M |-> IF m \in OwnersInit THEN "owner"
                         ELSE IF m \in MembersInit THEN "member" ELSE None]

Init ==
  /\ role = InitRole
  /\ signedIn = SignedInit
  /\ removed = RemovedInit
  /\ arch = [m \in M |-> IF m \in ArchOwners THEN "owner" ELSE "member"]
  /\ links = {[id |-> i, m |-> LegacyList[i][1], k |-> LegacyList[i][2],
               r |-> LegacyList[i][3], st |-> "live", gen |-> 0,
               short |-> FALSE] : i \in DOMAIN LegacyList}
  /\ dead = {}
  /\ delGen = [m \in M |-> 0]
  /\ reqs = [i \in 1..MaxReqs |-> Free]
  /\ nextReq = 1
  /\ nextId = Cardinality(LegacySet) + 1
  /\ chain = <<>>
  /\ box = BoxInit
  /\ acct = AcctInit
  /\ secretHeld = (BoxInit = "on")
  /\ rec = [a \in Accounts |-> IF BoxInit = "on" /\ a = AcctInit
                               THEN Cardinality(OwnersInit \cup MembersInit)
                               ELSE -1]
  /\ seats = [a \in Accounts |-> SeatsInit]
  /\ others = [a \in Accounts |-> 0]
  /\ lastOk = (BoxInit = "on")
  /\ noSecretGap = FALSE
  /\ itGap = [a \in Accounts |-> FALSE]
  /\ strand = [a \in Accounts |-> None]
  /\ leaving = {}
  /\ hist = {}
  /\ seen = FALSE
  /\ steps = 0

Seats0 == <<box, acct, secretHeld, rec, seats, others, lastOk, noSecretGap,
            itGap, strand, leaving>>
Ghosts0 == <<delGen>>

\* ---------------------------------------------------------------------------
\* Links (server/auth.ts). A mint drops the member's older unconsumed rows of
\* the same kind (mintInvite); so does a revoke (olderUnconsumedKeys).

OlderSameKind(m, k) == {w \in links : w.m = m /\ w.k = k /\ w.st # "consumed"}

\* invites.mint / mintRecovery (owner kind, officeOwner, callerLive at the
\* mint); invites.mintSelf (self kind, the caller's own record); the admin
\* socket (owner kind, while an owner exists; 15 minutes for an owner).
Mint(c, m, k) ==
  /\ On("links") /\ Ext
  /\ nextId <= MaxLinks
  /\ Live(m)
  /\ \/ k = "owner" /\ c \in M /\ OwnerSession(c)
     \/ k = "self" /\ c = m /\ c \in signedIn
     \/ k = "owner" /\ c = "admin" /\ HasOwner
  /\ LET drop == OlderSameKind(m, k)
         short == c = "admin" /\ role[m] = "owner"
     IN /\ links' = (links \ drop) \cup
                    {[id |-> nextId, m |-> m, k |-> k, r |-> role[m],
                      st |-> "live", gen |-> delGen[m], short |-> short]}
        /\ dead' = dead \cup {w.id : w \in drop}
  /\ nextId' = nextId + 1
  /\ Mark(IF c = "admin" THEN "mintAdmin" ELSE "mint")
  /\ UNCHANGED <<role, signedIn, removed, arch, Ghosts0, reqs, nextReq,
                 chain, Seats0, hist>>

\* invites.revoke: an owner any row, a member its own.
Revoke(c, id) ==
  /\ On("links") /\ Ext
  /\ c \in signedIn
  /\ \E w \in links :
       /\ w.id = id
       /\ role[c] = "owner" \/ w.m = c
       /\ LET drop == {w} \cup {x \in links : x.m = w.m /\ x.k = w.k
                                  /\ x.st # "consumed" /\ x.id < w.id}
          IN /\ links' = IF "revokeKeepsRow" \in Bugs THEN links
                         ELSE links \ drop
             /\ dead' = dead \cup {x.id : x \in drop}
  /\ Mark("revoke")
  /\ UNCHANGED <<role, signedIn, removed, arch, Ghosts0, reqs, nextReq,
                 nextId, chain, Seats0, hist>>

\* invites.extend (extendRefusal): an owner kind row, not consumed, not
\* short, its member live, no newer row of that member and kind.
Extend(c, id) ==
  /\ On("links") /\ Ext
  /\ OwnerSession(c)
  /\ \E w \in links :
       /\ w.id = id /\ w.k = "owner" /\ w.st = "expired" /\ ~w.short
       /\ Live(w.m)
       /\ ~\E x \in links : x.m = w.m /\ x.k = w.k /\ x.id > w.id
       /\ links' = (links \ {w}) \cup {[w EXCEPT !.st = "live"]}
  /\ Mark("extend")
  /\ UNCHANGED <<role, signedIn, removed, arch, dead, Ghosts0, reqs,
                 nextReq, nextId, chain, Seats0, hist>>

Expire(id) ==
  /\ On("links") /\ Ext
  /\ \E w \in links :
       /\ w.id = id /\ w.st = "live"
       /\ links' = (links \ {w}) \cup {[w EXCEPT !.st = "expired"]}
  /\ Mark("expire")
  /\ UNCHANGED <<role, signedIn, removed, arch, dead, Ghosts0, reqs,
                 nextReq, nextId, chain, Seats0, hist>>

\* acceptInvite on a sign-in link, in one auth mutex link: live, not
\* expired, its member's record exists, the role at mint is the live role.
\* An email row is refused here: it signs in only through its code.
Accept(id) ==
  /\ On("links") /\ Ext
  /\ \E w \in links :
       /\ w.id = id /\ w.k \in {"owner", "self"}
       /\ \/ w.st = "live"
          \/ "acceptConsumed" \in Bugs /\ w.st = "consumed"
          \/ "acceptExpired" \in Bugs /\ w.st = "expired"
       /\ Live(w.m) \/ "acceptGone" \in Bugs
       /\ \/ w.r = role[w.m]
          \/ "noRoleCheck" \in Bugs
          \/ "acceptGone" \in Bugs /\ ~Live(w.m)
       /\ links' = (links \ {w}) \cup {[w EXCEPT !.st = "consumed"]}
       /\ dead' = dead \cup {id}
       /\ signedIn' = IF Live(w.m) THEN signedIn \cup {w.m} ELSE signedIn
       /\ hist' = hist
            \cup (IF id \in dead \/ w.st # "live" \/ ~Live(w.m)
                     \/ w.r # role[w.m]
                  THEN {Ev("NoDeadLinkAdmits", None)} ELSE {})
            \cup (IF w.gen < delGen[w.m]
                  THEN {Ev("DeletedLinkDead", None)} ELSE {})
  /\ Mark("accept")
  /\ UNCHANGED <<role, removed, arch, Ghosts0, reqs, nextReq, nextId, chain,
                 Seats0>>

\* Sign out: refused for the last signed-in owner.
SignOut(c) ==
  /\ On("links") /\ Ext
  /\ c \in signedIn
  /\ ~(role[c] = "owner" /\ \A o \in Owners \ {c} : o \notin signedIn)
  /\ signedIn' = signedIn \ {c}
  /\ Mark("signOut")
  /\ UNCHANGED <<role, removed, arch, links, dead, Ghosts0, reqs, nextReq,
                 nextId, chain, Seats0, hist>>

\* The admin socket's revoke (revokeSignIns): sessions and unused links.
AdminRevoke(m) ==
  /\ On("links") /\ Ext
  /\ Live(m)
  /\ LET drop == {w \in links : w.m = m /\ w.st # "consumed"}
     IN /\ links' = links \ drop
        /\ dead' = dead \cup {w.id : w \in drop}
  /\ signedIn' = signedIn \ {m}
  /\ Mark("adminRevoke")
  /\ UNCHANGED <<role, removed, arch, Ghosts0, reqs, nextReq, nextId, chain,
                 Seats0, hist>>

\* ---------------------------------------------------------------------------
\* Roles: users.update, a human owner only, check and write in one step.
\* A demote of an owner keeps one owner record and one signed-in owner.
Promote(c, via, m) ==
  /\ On("roles") /\ Ext
  /\ role[m] = "member"
  /\ (via = "session" /\ OwnerSession(c))
     \/ ("agentPromotes" \in Bugs /\ via = "agent" /\ role[c] = "owner")
  /\ role' = [role EXCEPT ![m] = "owner"]
  /\ hist' = hist \cup (IF via = "session" THEN {}
                        ELSE {Ev("OwnerByRules", None)})
  /\ Mark("promote")
  /\ UNCHANGED <<signedIn, removed, arch, links, dead, Ghosts0, reqs,
                 nextReq, nextId, chain, Seats0>>

Demote(c, m) ==
  /\ On("roles") /\ Ext
  /\ OwnerSession(c) /\ role[m] = "owner"
  /\ Owners \ {m} # {}
  /\ ~(m \in signedIn /\ \A o \in Owners \ {m} : o \notin signedIn)
  /\ role' = [role EXCEPT ![m] = "member"]
  /\ Mark("demote")
  /\ UNCHANGED <<signedIn, removed, arch, links, dead, Ghosts0, reqs,
                 nextReq, nextId, chain, Seats0, hist>>

\* ---------------------------------------------------------------------------
\* The setup claim and the legacy rows (auth.ts claimOwnership,
\* acceptInvite). Neither takes a seat: an office with no owner has its box
\* off (BoxOnHasOwner).
MakeOwner(m) ==
  /\ role' = [role EXCEPT ![m] = "owner"]
  /\ signedIn' = signedIn \cup {m}

Claim(m) ==
  /\ On("legacy") /\ Ext
  /\ ~HasOwner \/ "claimWithOwner" \in Bugs
  /\ m \notin removed
  /\ MakeOwner(m)
  /\ hist' = hist \cup (IF HasOwner THEN {Ev("OwnerByRules", None)} ELSE {})
  /\ Mark("claim")
  /\ UNCHANGED <<removed, arch, links, dead, Ghosts0, reqs, nextReq, nextId,
                 chain, Seats0>>

\* A bootstrap row: with an owner, every bootstrap row is swept; without
\* one, the chosen member becomes the owner and the rows are swept.
Bootstrap(id) ==
  /\ On("legacy") /\ Ext
  /\ \E w \in links :
       /\ w.id = id /\ w.k = "bootstrap" /\ w.st = "live"
       /\ LET boot == {x \in links : x.k = "bootstrap" /\ x.st = "live"}
          IN /\ links' = (links \ boot) \cup
                         {[x EXCEPT !.st = "consumed"] : x \in boot}
             /\ dead' = dead \cup {x.id : x \in boot}
       /\ IF HasOwner
          THEN /\ UNCHANGED <<role, signedIn>>
               /\ Mark("bootstrapRefused")
          ELSE /\ MakeOwner(w.m)
               /\ Mark("bootstrap")
  /\ UNCHANGED <<removed, arch, Ghosts0, reqs, nextReq, nextId, chain,
                 Seats0, hist>>

\* ---------------------------------------------------------------------------
\* Requests that add a member through takeSeat: users.create,
\* users.restore, and the accept of a legacy new-member row (its seat gate,
\* auth-middleware.ts). With the box off and nothing queued, takeSeat's step
\* runs in microtasks only: the add is in the same step.

Start(q) ==
  /\ nextReq <= MaxReqs /\ Len(chain) < MaxChain
  /\ nextReq' = nextReq + 1
  /\ reqs' = [reqs EXCEPT ![nextReq] = q]
  /\ chain' = Append(chain, Item("seat", nextReq, None))
  /\ Mark("queued")
  /\ UNCHANGED <<role, signedIn, removed, arch, links, dead, Ghosts0, nextId,
                 Seats0, hist>>

Req(op, c, via, m, r, w) ==
  [Free EXCEPT !.op = op, !.c = c, !.via = via, !.m = m, !.r = r,
               !.pc = "wait", !.cnt0 = Count, !.w = w]

\* users.create: no await before takeSeat.
Create(c, via, m, r) ==
  /\ On("create") /\ Ext
  /\ ~Live(m) /\ m \notin removed
  /\ \/ CreateAllowed(c, via, r)
     \/ "proxyOwner" \in Bugs /\ via = "agent" /\ role[c] = "owner"
  /\ Start(Req("create", c, via, m, r, 0))

\* users.restore awaits revokeApiTokensOfUser, then revokeInvitesForUser,
\* before takeSeat. The first waits on the API token lock, which a token's
\* message send holds across its send: a window on every box state.
Restore(c, m) ==
  /\ On("restore") /\ Ext
  /\ m \in removed /\ ~Live(m)
  /\ RestoreAllowed(c)
  /\ nextReq <= MaxReqs
  /\ nextReq' = nextReq + 1
  /\ reqs' = [reqs EXCEPT ![nextReq] =
               [Req("restore", c, "session", m, None, 0)
                  EXCEPT !.pc = "pre"]]
  /\ Mark("restoreStart")
  /\ UNCHANGED <<role, signedIn, removed, arch, links, dead, Ghosts0, nextId,
                 chain, Seats0, hist>>

\* The end of both awaits: the member's unconsumed rows go (one step: while
\* the member has no record, no mint, accept or extend touches its rows). A
\* failed links write puts them back and throws: the restore ends there.
RestoreGo(i) ==
  /\ Ext
  /\ reqs[i].op = "restore" /\ reqs[i].pc = "pre"
  /\ LET drop == {w \in links : w.m = reqs[i].m /\ w.st # "consumed"}
         Go == /\ Len(chain) < MaxChain
               /\ reqs' = [reqs EXCEPT ![i].pc = "wait", ![i].cnt0 = Count]
               /\ chain' = Append(chain, Item("seat", i, None))
     IN \/ /\ Go
           /\ IF "restoreKeepsLinks" \in Bugs THEN UNCHANGED <<links, dead>>
              ELSE /\ links' = links \ drop
                   /\ dead' = dead \cup {w.id : w \in drop}
           /\ Mark("restoreGo")
        \/ /\ On("writeFails") /\ drop # {}
           /\ UNCHANGED <<links, dead>>
           /\ IF "restoreLinksFailOpen" \in Bugs THEN Go
              ELSE /\ reqs' = [reqs EXCEPT ![i] = Free]
                   /\ UNCHANGED chain
           /\ Mark("restoreLinksFail")
  /\ UNCHANGED <<role, signedIn, removed, arch, Ghosts0, nextReq, nextId,
                 Seats0, hist>>

AcceptLegacy(id) ==
  /\ On("legacy") /\ Ext
  /\ \E w \in links :
       /\ w.id = id /\ w.k = "legacy" /\ w.st = "live"
       /\ Start(Req("legacy", None, None, w.m, w.r, id))

\* The head of the chain is a seat item. No call: the box is off, locked,
\* or accepted with its secret file gone.
SeatNoCall ==
  /\ Step
  /\ chain # <<>> /\ Head(chain).k = "seat"
  /\ LET i == Head(chain).rid
         q == reqs[i]
     IN /\ q.pc = "wait"
        /\ \/ box = "off" /\ DoAdd(q, i, Tail(chain), {})
              /\ noSecretGap' = noSecretGap /\ AddMark(q, "seatOff")
           \/ box = "on" /\ ~secretHeld /\ DoAdd(q, i, Tail(chain), {})
              /\ noSecretGap' = TRUE /\ AddMark(q, "seatNoSecret")
           \/ box = "locked" /\ chain' = Tail(chain)
              /\ reqs' = [reqs EXCEPT ![i] = Free]
              /\ noSecretGap' = noSecretGap
              /\ UNCHANGED <<role, removed, signedIn, links, dead, hist>>
              /\ Mark("seatLocked")
  /\ UNCHANGED <<arch, delGen, nextReq, nextId, box, acct,
                 secretHeld, rec, seats, others, lastOk, itGap, strand,
                 leaving>>

\* The call goes out with add=true and the count read now, plus 1.
SeatSend ==
  /\ Step
  /\ chain # <<>> /\ Head(chain).k = "seat"
  /\ box = "on" /\ secretHeld
  /\ LET i == Head(chain).rid
     IN /\ reqs[i].pc = "wait"
        /\ reqs' = [reqs EXCEPT ![i].pc = "sent",
                     ![i].sent = (IF "readAtEnqueue" \in Bugs
                                  THEN reqs[i].cnt0 ELSE Count) + 1]
  /\ Mark("seatSend")
  /\ UNCHANGED <<role, signedIn, removed, arch, links, dead, Ghosts0,
                 nextReq, nextId, chain, Seats0, hist>>

\* The service answers (recordSeats); on ok or unreachable the add runs in
\* the same microtask. A refusal adds nothing.
SeatAnswer ==
  /\ Step
  /\ chain # <<>> /\ Head(chain).k = "seat"
  /\ LET i == Head(chain).rid
         q == reqs[i]
         a == acct
         fits == others[a] + q.sent <= seats[a]
     IN /\ q.pc = "sent"
        /\ \/ /\ fits
              /\ rec' = [rec EXCEPT ![a] = q.sent]
              /\ strand' = [strand EXCEPT ![a] = None]
              /\ lastOk' = TRUE /\ noSecretGap' = FALSE
              /\ itGap' = [itGap EXCEPT ![a] = FALSE]
              /\ DoAdd(q, i, Tail(chain),
                   IF AddOk(q) /\ ~Stale(q) /\ Count + 1 > q.sent
                   THEN {Ev("NoAddPastSeats", None)} ELSE {})
              /\ AddMark(q, "seatOk")
           \/ /\ ~fits
              /\ chain' = Tail(chain) /\ reqs' = [reqs EXCEPT ![i] = Free]
              /\ UNCHANGED <<role, removed, signedIn, links, dead, hist,
                             rec, lastOk, noSecretGap, itGap, strand>>
              /\ Mark("seatFull")
           \/ /\ On("outage")
              /\ lastOk' = FALSE
              /\ DoAdd(q, i, Tail(chain), {})
              /\ UNCHANGED <<rec, noSecretGap, itGap, strand>>
              /\ AddMark(q, "seatUnreachable")
           \/ /\ On("refusals")
              /\ lastOk' = FALSE
              /\ chain' = Tail(chain) /\ reqs' = [reqs EXCEPT ![i] = Free]
              /\ UNCHANGED <<role, removed, signedIn, links, dead, hist,
                             rec, noSecretGap, itGap, strand>>
              /\ Mark("seatRefused")
  /\ UNCHANGED <<arch, delGen, nextReq, nextId, box, acct,
                 secretHeld, seats, others, leaving>>

\* ---------------------------------------------------------------------------
\* users.delete (office-users-routes.ts): authorize, the awaits before the
\* removal, then in one auth mutex link the route's check again (task
\* 14968e3e), the lockout checks and the record
\* (archived first), the release enqueued in the same tick, the
\* secretsChanged await, evictSessionsForUserId, revokeInvitesForUser.

Delete(c, m) ==
  /\ On("delete") /\ Ext
  /\ Live(m) /\ DeleteGuard(c, m)
  /\ nextReq <= MaxReqs
  /\ reqs' = [reqs EXCEPT ![nextReq] =
               [Free EXCEPT !.op = "delete", !.c = c, !.via = "session",
                            !.m = m, !.pc = "remove"]]
  /\ nextReq' = nextReq + 1
  /\ Mark("deleteStart")
  /\ UNCHANGED <<role, signedIn, removed, arch, links, dead, Ghosts0, nextId,
                 chain, Seats0, hist>>

Strands(m) ==
  role[m] = "owner" /\ m \in signedIn
  /\ \A o \in Owners \ {m} : o \notin signedIn

DeleteRemove(i) ==
  /\ Ext
  /\ reqs[i].op = "delete" /\ reqs[i].pc = "remove"
  /\ LET q == reqs[i]
     IN IF ~DeleteGuard(q.c, q.m) /\ "staleCaller" \notin Bugs
        THEN /\ reqs' = [reqs EXCEPT ![i] = Free]
             /\ UNCHANGED <<role, removed, arch, delGen, chain, hist>>
             /\ Mark("deleteStale")
        ELSE IF ~Live(q.m) \/ Owners = {q.m} \/ Strands(q.m)
        THEN /\ reqs' = [reqs EXCEPT ![i] = Free]
             /\ UNCHANGED <<role, removed, arch, delGen, chain, hist>>
             /\ Mark("deleteRefused")
        ELSE /\ role' = [role EXCEPT ![q.m] = None]
             /\ removed' = removed \cup {q.m}
             /\ arch' = [arch EXCEPT ![q.m] = role[q.m]]
             /\ delGen' = [delGen EXCEPT ![q.m] = @ + 1]
             /\ chain' = Append(chain, Item("release", 0, None))
             /\ reqs' = [reqs EXCEPT ![i].pc = "secrets"]
             /\ hist' = hist \cup
                  (IF DeleteAllowed(q.c, q.m) THEN {}
                   ELSE {Ev("RemoveByLiveCaller", None)})
             /\ Mark("deleteRemove")
  /\ UNCHANGED <<signedIn, links, dead, nextReq, nextId, Seats0>>

DeleteSecrets(i) ==
  /\ Ext
  /\ reqs[i].op = "delete" /\ reqs[i].pc = "secrets"
  /\ reqs' = [reqs EXCEPT ![i].pc = "evict"]
  /\ Mark("deleteSecrets")
  /\ UNCHANGED <<role, signedIn, removed, arch, links, dead, Ghosts0,
                 nextReq, nextId, chain, Seats0, hist>>

DeleteEvict(i) ==
  /\ Ext
  /\ reqs[i].op = "delete" /\ reqs[i].pc = "evict"
  /\ signedIn' = signedIn \ {reqs[i].m}
  /\ reqs' = [reqs EXCEPT ![i].pc = "links"]
  /\ Mark("deleteEvict")
  /\ UNCHANGED <<role, removed, arch, links, dead, Ghosts0, nextReq, nextId,
                 chain, Seats0, hist>>

\* revokeInvitesForUser: the unconsumed rows of the member. A failed write
\* puts them back and throws; a retry finds no member and revokes nothing
\* (a restore revokes them: RestoreGo).
DeleteLinks(i) ==
  /\ Ext
  /\ reqs[i].op = "delete" /\ reqs[i].pc = "links"
  /\ LET m == reqs[i].m
         drop == {w \in links : w.m = m /\ w.st # "consumed"}
     IN \/ /\ IF "revokeNothing" \in Bugs THEN UNCHANGED <<links, dead>>
              ELSE /\ links' = links \ drop
                   /\ dead' = dead \cup {w.id : w \in drop}
           /\ Mark("deleteLinks")
        \/ /\ On("writeFails") /\ drop # {}
           /\ UNCHANGED <<links, dead>>
           /\ Mark("deleteLinksFail")
  /\ reqs' = [reqs EXCEPT ![i] = Free]
  /\ UNCHANGED <<role, signedIn, removed, arch, delGen, nextReq, nextId,
                 chain, Seats0, hist>>

\* ---------------------------------------------------------------------------
\* The other chain items: a release or a check-in (the same call), a
\* paste, the box on and off (enterprise-seats.ts).

\* add=false is never refused for the count; it raises N when over.
Record(a, n) ==
  /\ rec' = [rec EXCEPT ![a] = n]
  /\ seats' = [seats EXCEPT ![a] = Max(@, others[a] + n)]
  /\ strand' = [strand EXCEPT ![a] = None]

Unchanged1 == UNCHANGED <<role, signedIn, removed, arch, links, dead,
                          Ghosts0, reqs, nextReq, nextId, others, hist>>

\* A members-0 call on the old secret of account a (zeroOld): the uncheck,
\* the paste's call to the old account, a retry at a check-in. Its outcome:
\* "ok" frees the count; "kept" (unreachable, rate limited) keeps the secret
\* in `leaving`; "dropped" (a refusal for the secret) ends it, and the count
\* stays (IT removes the office on the account page).
ZeroOuts == {"ok"} \cup (IF On("outage") \/ On("refusals") THEN {"kept"}
                         ELSE {})
                   \cup (IF On("refusals") THEN {"dropped"} ELSE {})
\* rec, seats and strand after zero calls with the outcomes `out` (a
\* function on the accounts called).
ZRec(out) == [a \in Accounts |->
               IF a \in DOMAIN out /\ out[a] = "ok" THEN 0 ELSE rec[a]]
ZSeats(out) == [a \in Accounts |->
                 IF a \in DOMAIN out /\ out[a] = "ok"
                 THEN Max(seats[a], others[a]) ELSE seats[a]]
ZStrand(out) == [a \in Accounts |->
                  IF a \in DOMAIN out /\ out[a] = "ok" THEN None
                  ELSE IF a \in DOMAIN out /\ out[a] = "dropped" /\ rec[a] > 0
                  THEN "oldSecretRefused" ELSE strand[a]]
ZKept(out) == {a \in DOMAIN out : out[a] = "kept"}
\* The branch names of the outcomes, for the witnesses.
ZMarks(pre, out) == {pre \o out[a] : a \in DOMAIN out}

ReleaseItem ==
  /\ Step
  /\ chain # <<>> /\ Head(chain).k = "release"
  /\ chain' = Tail(chain)
  /\ IF box = "on" /\ secretHeld
     THEN \/ /\ Record(acct, Count)
             /\ lastOk' = TRUE /\ noSecretGap' = FALSE
             /\ itGap' = [itGap EXCEPT ![acct] = FALSE]
             /\ Mark("releaseOk")
          \/ /\ On("outage") \/ On("refusals")
             /\ lastOk' = FALSE
             /\ UNCHANGED <<rec, seats, noSecretGap, itGap, strand>>
             /\ Mark("releaseFailed")
     ELSE /\ noSecretGap' = (noSecretGap \/ box = "on")
          /\ UNCHANGED <<rec, seats, lastOk, itGap, strand>>
          /\ Mark("releaseNoCall")
  /\ UNCHANGED <<box, acct, secretHeld, leaving>>
  /\ Unchanged1

\* checkIn: first members 0 with each old secret in `leaving`, then the
\* release call on the connected secret.
CheckInItem ==
  /\ Step
  /\ chain # <<>> /\ Head(chain).k = "checkIn"
  /\ chain' = Tail(chain)
  /\ \E out \in [leaving -> ZeroOuts] :
       LET r1 == ZRec(out)
           s1 == ZSeats(out)
           t1 == ZStrand(out)
       IN /\ leaving' = ZKept(out)
          /\ IF box = "on" /\ secretHeld
             THEN \/ /\ rec' = [r1 EXCEPT ![acct] = Count]
                     /\ seats' = [s1 EXCEPT ![acct] =
                                    Max(@, others[acct] + Count)]
                     /\ strand' = [t1 EXCEPT ![acct] = None]
                     /\ lastOk' = TRUE /\ noSecretGap' = FALSE
                     /\ itGap' = [itGap EXCEPT ![acct] = FALSE]
                     /\ seen' = (seen \/ Watch \in
                                 ZMarks("retry", out) \cup {"releaseOk"})
                  \/ /\ On("outage") \/ On("refusals")
                     /\ rec' = r1 /\ seats' = s1 /\ strand' = t1
                     /\ lastOk' = FALSE
                     /\ UNCHANGED <<noSecretGap, itGap>>
                     /\ seen' = (seen \/ Watch \in
                                 ZMarks("retry", out) \cup {"releaseFailed"})
             ELSE /\ rec' = r1 /\ seats' = s1 /\ strand' = t1
                  /\ noSecretGap' = (noSecretGap \/ box = "on")
                  /\ UNCHANGED <<lastOk, itGap>>
                  /\ seen' = (seen \/ Watch \in
                              ZMarks("retry", out) \cup {"releaseNoCall"})
  /\ UNCHANGED <<box, acct, secretHeld>>
  /\ Unchanged1

\* pasteSecret: add=false with the pasted secret; only an ok stores it. After
\* an ok, the old secret of another account gets members 0 (zeroOld), and a
\* kept old secret of the pasted account leaves `leaving`.
PasteItem ==
  /\ Step
  /\ chain # <<>> /\ Head(chain).k = "paste"
  /\ chain' = Tail(chain)
  /\ LET b == Head(chain).a
         old == acct
         other == old \notin {None, b}
         lv == IF "pasteKeepsLeaving" \in Bugs THEN leaving
               ELSE leaving \ {b}
     IN IF box = "off"
        THEN /\ UNCHANGED <<box, acct, secretHeld, rec, seats, lastOk,
                            noSecretGap, itGap, strand, leaving>>
             /\ Mark("pasteOff")
        ELSE \/ /\ \E out \in
                     [(IF other /\ secretHeld /\ "pasteNoZero" \notin Bugs
                       THEN {old} ELSE {}) -> ZeroOuts] :
                     LET r1 == ZRec(out)
                         s1 == ZSeats(out)
                         t1 == ZStrand(out)
                         t2 == IF other /\ DOMAIN out = {} /\ rec[old] > 0
                               THEN [t1 EXCEPT ![old] =
                                       IF secretHeld THEN "pasteNoZero"
                                       ELSE "secretFileLost"]
                               ELSE t1
                     IN /\ rec' = [r1 EXCEPT ![b] = Count]
                        /\ seats' = [s1 EXCEPT ![b] =
                                       Max(@, others[b] + Count)]
                        /\ strand' = [t2 EXCEPT ![b] = None]
                        /\ leaving' = lv \cup ZKept(out)
                        /\ seen' = (seen \/ Watch \in
                                    ZMarks("pasteZero", out) \cup
                                    {IF ~other THEN "paste"
                                     ELSE IF secretHeld THEN "pasteOther"
                                     ELSE "pasteNoSecret"})
                /\ box' = "on" /\ acct' = b /\ secretHeld' = TRUE
                /\ lastOk' = TRUE /\ noSecretGap' = FALSE
                /\ itGap' = [itGap EXCEPT ![b] = FALSE]
             \/ /\ On("outage") \/ On("refusals")
                /\ UNCHANGED <<box, acct, secretHeld, rec, seats, lastOk,
                               noSecretGap, itGap, strand, leaving>>
                /\ Mark("pasteFailed")
  /\ Unchanged1

OnItem ==
  /\ Step
  /\ chain # <<>> /\ Head(chain).k = "on"
  /\ chain' = Tail(chain)
  /\ box' = IF box = "off" THEN "locked" ELSE box
  /\ Mark("on")
  /\ UNCHANGED <<acct, secretHeld, rec, seats, lastOk, noSecretGap, itGap,
                 strand, leaving>>
  /\ Unchanged1

\* setEnabled(false): members 0 with the secret when accepted with one
\* (zeroOld: an unreachable or rate-limited call keeps the secret in
\* `leaving`), then the box is off with no secret and nothing accepted.
OffItem ==
  /\ Step
  /\ chain # <<>> /\ Head(chain).k = "off"
  /\ chain' = Tail(chain)
  /\ \/ /\ box = "on" /\ secretHeld
        /\ Record(acct, 0)
        /\ UNCHANGED leaving
        /\ Mark("offOk")
     \/ /\ box = "on" /\ secretHeld /\ (On("outage") \/ On("refusals"))
        /\ IF "uncheckDrops" \in Bugs
           THEN /\ strand' = IF rec[acct] > 0
                             THEN [strand EXCEPT ![acct] = "uncheckDrops"]
                             ELSE strand
                /\ UNCHANGED leaving
           ELSE /\ leaving' = leaving \cup {acct}
                /\ UNCHANGED strand
        /\ UNCHANGED <<rec, seats>>
        /\ Mark("offKept")
     \/ /\ box = "on" /\ secretHeld /\ On("refusals")
        /\ strand' = IF rec[acct] > 0
                     THEN [strand EXCEPT ![acct] = "oldSecretRefused"]
                     ELSE strand
        /\ UNCHANGED <<rec, seats, leaving>>
        /\ Mark("offRefused")
     \/ /\ box = "on" /\ ~secretHeld
        /\ strand' = IF rec[acct] > 0
                     THEN [strand EXCEPT ![acct] = "secretFileLost"]
                     ELSE strand
        /\ UNCHANGED <<rec, seats, leaving>>
        /\ Mark("offNoSecret")
     \/ /\ box \in {"off", "locked"}
        /\ UNCHANGED <<rec, seats, strand, leaving>>
        /\ Mark("offPlain")
  /\ box' = "off" /\ acct' = None /\ secretHeld' = FALSE
  /\ lastOk' = FALSE /\ noSecretGap' = FALSE
  /\ UNCHANGED itGap
  /\ Unchanged1

\* An owner's Settings action enqueues the item.
Settings(c, k, a) ==
  /\ On("box") /\ Ext
  /\ OwnerSession(c) \/ ("boxNoOwner" \in Bugs /\ k = "on")
  /\ Len(chain) < MaxChain
  /\ chain' = Append(chain, Item(k, 0, a))
  /\ Mark("settings")
  /\ UNCHANGED <<role, signedIn, removed, arch, links, dead, Ghosts0, reqs,
                 nextReq, nextId, Seats0, hist>>

\* ---------------------------------------------------------------------------
\* The environment: the other offices, IT, the hourly check-in, a lost
\* secret file.
Env ==
  /\ On("env") /\ Ext
  /\ \/ \E a \in Accounts, k \in 0..OthersMax :
          /\ others' = [others EXCEPT ![a] = k]
          /\ UNCHANGED <<chain, rec, seats, secretHeld, itGap, strand>>
     \/ \E a \in Accounts, n \in 0..SeatsMax :
          /\ n >= others[a] + Max(rec[a], 0)
          /\ seats' = [seats EXCEPT ![a] = n]
          /\ UNCHANGED <<chain, rec, others, secretHeld, itGap, strand>>
     \/ \E a \in Accounts :
          /\ rec[a] >= 0
          /\ rec' = [rec EXCEPT ![a] = -1]
          /\ itGap' = [itGap EXCEPT ![a] = TRUE]
          /\ strand' = [strand EXCEPT ![a] = None]
          /\ UNCHANGED <<chain, seats, others, secretHeld>>
     \/ /\ (box = "on" /\ secretHeld) \/ leaving # {}
        /\ Len(chain) < MaxChain
        /\ chain' = Append(chain, Item("checkIn", 0, None))
        /\ UNCHANGED <<rec, seats, others, secretHeld, itGap, strand>>
     \/ /\ box = "on" /\ secretHeld
        /\ secretHeld' = FALSE
        /\ UNCHANGED <<chain, rec, seats, others, itGap, strand>>
  /\ Mark("env")
  /\ UNCHANGED <<role, signedIn, removed, arch, links, dead, Ghosts0, reqs,
                 nextReq, nextId, box, acct, lastOk, noSecretGap, leaving,
                 hist>>

\* ---------------------------------------------------------------------------
Ids == 1..MaxLinks
Callers == M \cup {"admin"}

Next ==
  \/ \E c \in Callers, m \in M, k \in {"owner", "self"} : Mint(c, m, k)
  \/ \E c \in M, id \in Ids : Revoke(c, id) \/ Extend(c, id)
  \/ \E id \in Ids : Expire(id) \/ Accept(id) \/ Bootstrap(id)
                     \/ AcceptLegacy(id)
  \/ \E c \in M : SignOut(c)
  \/ \E m \in M : AdminRevoke(m) \/ Claim(m)
  \/ \E c, m \in M, via \in {"session", "agent"} : Promote(c, via, m)
  \/ \E c, m \in M : Demote(c, m) \/ Restore(c, m) \/ Delete(c, m)
  \/ \E c, m \in M, via \in {"session", "agent"}, r \in Roles :
       Create(c, via, m, r)
  \/ SeatNoCall \/ SeatSend \/ SeatAnswer
  \/ \E i \in 1..MaxReqs : DeleteRemove(i) \/ DeleteSecrets(i)
                           \/ DeleteEvict(i) \/ DeleteLinks(i)
                           \/ RestoreGo(i)
  \/ ReleaseItem \/ CheckInItem \/ PasteItem \/ OnItem \/ OffItem
  \/ \E c \in M : Settings(c, "on", None) \/ Settings(c, "off", None)
                  \/ \E a \in Accounts : Settings(c, "paste", a)
  \/ Env

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties. An event is excused only by its own gap.
Holds(p) == \A e \in hist : e.p = p => e.cause \in KnownGaps

\* A revoked, replaced or used link admits nobody.
NoDeadLinkAdmits == Holds("NoDeadLinkAdmits")
\* A link minted before a member's delete never admits after it, also
\* after a restore.
DeletedLinkDead == Holds("DeletedLinkDead")
\* With nothing in the chain, the box connected with its secret and the
\* last call ok, the account counts this office's members once: no add or
\* release ran with no secret since, and IT did not remove the office.
CountedOnce ==
  (Idle /\ box = "on" /\ secretHeld /\ lastOk /\ ~noSecretGap
   /\ ~itGap[acct]) => rec[acct] = Count
\* No other account, and no account while the box is off, keeps a count
\* of this office, unless the office keeps its old secret to send members 0
\* again.
CountedOnceOff ==
  \A a \in Accounts :
    (a # acct /\ rec[a] > 0) => a \in leaving \/ strand[a] \in KnownGaps
\* The office keeps an old secret to send members 0 only for an account it
\* no longer uses: a retry never frees the count of the account it uses.
LeavingOnlyOld == acct \notin leaving
\* An add after an ok add=true call keeps the members within what the call
\* sent.
NoAddPastSeats == Holds("NoAddPastSeats")
\* An owner record is made only by the setup claim or a bootstrap row with
\* no owner, a legacy row, or an owner's session at the write.
OwnerByRules == Holds("OwnerByRules")
\* A create or a restore adds only for a caller still allowed at the write.
AddByLiveCaller == Holds("AddByLiveCaller")
\* The same for users.create alone: with the box off it has no window.
CreateByLiveCaller ==
  \A e \in hist : (e.p \in {"AddByLiveCaller", "OwnerByRules"} /\ e.op = "create")
                    => e.cause \in KnownGaps
\* A delete removes only for a caller still allowed at the write.
RemoveByLiveCaller == Holds("RemoveByLiveCaller")
\* The box is on only in an office with an owner.
BoxOnHasOwner == box # "off" => HasOwner

TypeOK ==
  /\ role \in [M -> Roles \cup {None}]
  /\ signedIn \subseteq M /\ removed \subseteq M
  /\ box \in {"off", "locked", "on"}
  /\ acct \in Accounts \cup {None}
  /\ leaving \subseteq Accounts
  /\ Len(chain) <= MaxChain + 2

\* The witness: the watched branch never runs (check.sh expects it violated).
W == ~seen

=============================================================================
