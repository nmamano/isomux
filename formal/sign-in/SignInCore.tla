----------------------------- MODULE SignInCore -----------------------------
(***************************************************************************)
(* The core.spthy claims that need no network attacker: each link and code *)
(* works once, a newer one ends the older one, a member delete ends what   *)
(* was made before it, a pairing binds the minter, an agent mints for its  *)
(* manager, and a signed-in browser takes no other member's link. The      *)
(* rules are core.spthy's, with the attacker's knowledge left out: anyone  *)
(* can use any link, code, session or credential at any time, which only   *)
(* adds traces. See formal/sign-in/README.md.                              *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, Sequences, TLC

CONSTANTS
  Owners,       \* the owner records (core.spthy CreateMember(o, 'owner'))
  Others,       \* the other members
  Families,     \* the step families this model runs (below)
  Bugs,         \* defects put back (mutants)
  Watch,        \* the tags a witness watches, as "<n>#<tag>" ({}: none)
  MaxSteps, MaxLinks, MaxSess, MaxCodes, MaxCreds, MaxAgents, MaxBrowsers

None == "none"
M == Owners \cup Others
Kinds == {"owner", "self"}
Anon == -1   \* an accept with no browser
NewBr == 0   \* an accept in a new browser
Stores == {"browser", "computer"}

\* Families: "links" (link mint, expire, extend, accept), "codes" (agents,
\* pairing codes, devices), "delete" (DeleteUser, Evict, Restore), "revoke"
\* (admin revoke, one session's revoke), "email" (the abstract email
\* sign-in).
On(f) == f \in Families

VARIABLES
  \* Server state (what the code keeps).
  rec,       \* [M -> BOOLEAN]: the record exists (getUserById)
  rows,      \* link rows <<t, m, k>> (mintInvite, acceptInvite)
  expired,   \* tokens whose time ran out (an Extend takes one back)
  sess,      \* session rows <<s, m, k>> (validateByHash)
  codes,     \* pairing codes <<c, m, store>> (PairingCodes)
  creds,     \* device credentials <<cr, m, store>>
  agents,    \* agents <<a, manager>>
  claimed,   \* the setup claim ran
  \* The browsers: the member it signed in as and its session cookie.
  brM, brCookie,
  \* Codes handed to an honest device (core.spthy !CodeForDevice).
  devCode,
  \* Id counters: each mint takes the next id.
  nT, nS, nC, nCr, nA, nB,
  \* Ghost state for the claims, set only from action parameters and other
  \* ghost state (never read from the server state above).
  linkFor,   \* t -> <<m, k>> the link was minted for
  sessFor,   \* s -> the member the session was made for
  codeFor,   \* c -> <<m, store>> the code was minted for
  credFor,   \* cr -> the member the redeemed code was minted for
  agentFor,  \* a -> the member the agent was made for
  spentT, spentC,     \* links accepted, codes redeemed
  supT, supC,         \* links and codes a newer one of the same kind ended
  delAt,     \* m -> the id counters at m's last DeleteUser, while no
             \* Restore came after it, else <<>>
  deadS, deadT, deadC, deadCr,  \* made before a DeleteUser whose Evict came
                                \* with no Restore between
  clean,     \* b -> the sessions b signed in with, while no RevokeSession of
             \* it and no Revoke, Evict or DeleteUser of its member since
  bad,       \* the claims a step broke (one tag per claim)
  seen,      \* how many tags of Watch the run saw, in order
  step       \* steps taken (MaxSteps bounds a run)

server == <<rec, rows, expired, sess, codes, creds, agents, claimed, brM,
            brCookie, devCode>>
ids == <<nT, nS, nC, nCr, nA, nB>>
ghost == <<linkFor, sessFor, codeFor, credFor, agentFor, spentT, spentC, supT,
           supC, delAt, deadS, deadT, deadC, deadCr, clean, bad>>
vars == <<server, ids, ghost, seen, step>>

Init ==
  /\ rec = [m \in M |-> TRUE]
  /\ rows = {} /\ expired = {} /\ sess = {} /\ codes = {} /\ creds = {}
  /\ agents = {} /\ claimed = FALSE
  /\ brM = [b \in 1..MaxBrowsers |-> None]
  /\ brCookie = [b \in 1..MaxBrowsers |-> 0]
  /\ devCode = {}
  /\ nT = 0 /\ nS = 0 /\ nC = 0 /\ nCr = 0 /\ nA = 0 /\ nB = 0
  /\ linkFor = [t \in 1..MaxLinks |-> <<None, None>>]
  /\ sessFor = [s \in 1..MaxSess |-> None]
  /\ codeFor = [c \in 1..MaxCodes |-> <<None, None>>]
  /\ credFor = [cr \in 1..MaxCreds |-> None]
  /\ agentFor = [a \in 1..MaxAgents |-> None]
  /\ spentT = {} /\ spentC = {} /\ supT = {} /\ supC = {}
  /\ delAt = [m \in M |-> <<>>]
  /\ deadS = {} /\ deadT = {} /\ deadC = {} /\ deadCr = {}
  /\ clean = [b \in 1..MaxBrowsers |-> {}]
  /\ bad = {} /\ seen = 0 /\ step = 0

\* Witness tags: a step marks the tags in T, and seen counts the tags of
\* Watch ("1#claim", "2#useSession") met in order (other steps may come between them). A tag names a
\* branch ("acceptNew"), or adds a member, a kind or a condition to it
\* ("accept:owner@m1").
MarkAny(T) ==
  seen' = IF \E t \in T : ToString(seen + 1) \o "#" \o t \in Watch
          THEN seen + 1 ELSE seen
Mark(t) == MarkAny({t})
At(t, m) == t \o "@" \o m
Flag(cond, tag) == IF cond THEN {tag} ELSE {}

\* A live session: its row is there and its member's record exists
\* (validateByHash, sessionLiveness).
LiveSess(s) == \E x \in sess : x[1] = s /\ rec[x[2]]
SessMember(s) == (CHOOSE x \in sess : x[1] = s)[2]
SessKind(s) == (CHOOSE x \in sess : x[1] = s)[3]
\* A request with session s acts as its member (core.spthy UseSession). Its
\* claim: a session made before a delete is not used after its Evict.
UseBad(s) == Flag(s \in deadS, "deletedSession")

\* A new session nS + 1 for m (the callers set its browser and nS).
NewSess(m, k) == sess' = sess \cup {<<nS + 1, m, k>>}

(* ---------- Members (core.spthy CreateMember, DeleteUser, Evict, Restore,
   Revoke). Owners and members exist from the start. ---------- *)

\* Clears the browsers' clean sessions of member m.
CleanOf(m) == [b \in 1..MaxBrowsers |-> {s \in clean[b] : sessFor[s] # m}]

DeleteUser(m) ==
  /\ On("delete") /\ rec[m]
  \* users.delete, one mutex section: the paired devices with their codes,
  \* then the record.
  /\ rec' = [rec EXCEPT ![m] = FALSE]
  /\ codes' = IF "deleteKeepsCodes" \in Bugs THEN codes ELSE {x \in codes : x[2] # m}
  /\ creds' = IF "deleteKeepsCreds" \in Bugs THEN creds ELSE {x \in creds : x[2] # m}
  /\ delAt' = [delAt EXCEPT ![m] = <<nS, nT, nC, nCr>>]
  /\ clean' = CleanOf(m)
  /\ MarkAny({"deleteUser", At("deleteUser", m)})
  /\ UNCHANGED <<rows, expired, sess, agents, claimed, brM, brCookie, devCode,
                 nT, nS, nC, nCr, nA, nB, linkFor, sessFor, codeFor, credFor,
                 agentFor, spentT, spentC, supT, supC, deadS, deadT, deadC,
                 deadCr, bad>>

\* What was made for m up to the counters in at.
MadeS(m, at) == {s \in 1..at[1] : sessFor[s] = m}
MadeT(m, at) == {t \in 1..at[2] : linkFor[t][1] = m}
MadeC(m, at) == {c \in 1..at[3] : codeFor[c][1] = m}
MadeCr(m, at) == {cr \in 1..at[4] : credFor[cr] = m}

Evict(m) ==
  /\ On("delete")
  \* evictSessionsForUserId, then revokeInvitesForUser. core.spthy lets it
  \* run at any time.
  /\ sess' = IF "evictKeepsSessions" \in Bugs THEN sess ELSE {x \in sess : x[2] # m}
  /\ rows' = IF "evictKeepsLinks" \in Bugs THEN rows ELSE {x \in rows : x[2] # m}
  /\ IF delAt[m] = <<>> THEN UNCHANGED <<deadS, deadT, deadC, deadCr>>
     ELSE /\ deadS' = deadS \cup MadeS(m, delAt[m])
          /\ deadT' = deadT \cup MadeT(m, delAt[m])
          /\ deadC' = deadC \cup MadeC(m, delAt[m])
          /\ deadCr' = deadCr \cup MadeCr(m, delAt[m])
  \* A step that changes nothing is left out (it only adds states).
  /\ <<sess', rows', deadS', deadT', deadC', deadCr'>>
       # <<sess, rows, deadS, deadT, deadC, deadCr>>
  /\ clean' = CleanOf(m)
  /\ MarkAny({"evict", At("evict", m)})
  /\ UNCHANGED <<rec, expired, codes, creds, agents, claimed, brM, brCookie,
                 devCode, nT, nS, nC, nCr, nA, nB, linkFor, sessFor, codeFor,
                 credFor, agentFor, spentT, spentC, supT, supC, delAt, bad>>

Restore(m) ==
  /\ On("delete") /\ ~rec[m]
  \* users.restore: the same id comes back; what the delete left is live
  \* again.
  /\ rec' = [rec EXCEPT ![m] = TRUE]
  /\ delAt' = [delAt EXCEPT ![m] = <<>>]
  \* Mutant restoreRevives: the restore brings back every session made for
  \* m (built from the ghost record; it checks that a delete ends what was
  \* made before it, not only what was live).
  /\ sess' = IF "restoreRevives" \in Bugs
             THEN sess \cup {<<s, m, "email">> : s \in MadeS(m, <<nS>>)}
             ELSE sess
  /\ MarkAny({"restore", At("restore", m)})
  /\ UNCHANGED <<rows, expired, codes, creds, agents, claimed, brM,
                 brCookie, devCode, nT, nS, nC, nCr, nA, nB, linkFor, sessFor,
                 codeFor, credFor, agentFor, spentT, spentC, supT, supC,
                 deadS, deadT, deadC, deadCr, clean, bad>>

Revoke(m) ==
  /\ On("revoke")
  \* revokeSignIns, one mutex section: the sessions, the unused links, the
  \* paired devices with their pending codes.
  /\ sess' = {x \in sess : x[2] # m}
  /\ rows' = {x \in rows : x[2] # m}
  /\ codes' = {x \in codes : x[2] # m}
  /\ creds' = {x \in creds : x[2] # m}
  /\ <<sess', rows', codes', creds'>> # <<sess, rows, codes, creds>>
  /\ clean' = CleanOf(m)
  /\ MarkAny({"revoke", At("revoke", m)})
  /\ UNCHANGED <<rec, expired, agents, claimed, brM, brCookie, devCode, nT,
                 nS, nC, nCr, nA, nB, linkFor, sessFor, codeFor, credFor,
                 agentFor, spentT, spentC, supT, supC, delAt, deadS, deadT,
                 deadC, deadCr, bad>>

RevokeSession(s) ==
  /\ On("revoke")
  /\ \E x \in sess : x[1] = s
  /\ sess' = {x \in sess : x[1] # s}
  /\ clean' = [b \in 1..MaxBrowsers |-> clean[b] \ {s}]
  /\ Mark("revokeSession")
  /\ UNCHANGED <<rec, rows, expired, codes, creds, agents, claimed, brM,
                 brCookie, devCode, nT, nS, nC, nCr, nA, nB, linkFor, sessFor,
                 codeFor, credFor, agentFor, spentT, spentC, supT, supC, delAt,
                 deadS, deadT, deadC, deadCr, bad>>

(* ---------- Sessions: the setup claim and email sign-in ---------- *)

\* A sign-in in a new browser: browser nB + 1 holds session nS + 1 of m.
SignInNewBrowser(m) ==
  /\ brM' = [brM EXCEPT ![nB + 1] = m]
  /\ brCookie' = [brCookie EXCEPT ![nB + 1] = nS + 1]
  /\ clean' = [clean EXCEPT ![nB + 1] = {nS + 1}]
  /\ nB' = nB + 1

Claim(o) ==
  /\ ~claimed /\ rec[o]
  /\ nS < MaxSess /\ nB < MaxBrowsers
  /\ claimed' = TRUE
  /\ NewSess(o, "claim")
  /\ sessFor' = [sessFor EXCEPT ![nS + 1] = o]
  /\ SignInNewBrowser(o)
  /\ nS' = nS + 1
  /\ Mark("claim")
  /\ UNCHANGED <<rec, rows, expired, codes, creds, agents, devCode, nT, nC,
                 nCr, nA, linkFor, codeFor, credFor, agentFor, spentT, spentC,
                 supT, supC, delAt, deadS, deadT, deadC, deadCr, bad>>

\* core.spthy EmailSignIn (the mailbox holder, in a new browser) and
\* MailboxSignIn (no browser): email.spthy has the protocol.
EmailSignIn(m, browser) ==
  /\ On("email") /\ rec[m] /\ nS < MaxSess
  /\ browser => nB < MaxBrowsers
  /\ NewSess(m, "email")
  /\ sessFor' = [sessFor EXCEPT ![nS + 1] = m]
  /\ IF browser THEN SignInNewBrowser(m)
     ELSE UNCHANGED <<brM, brCookie, clean, nB>>
  /\ nS' = nS + 1
  /\ Mark(IF browser THEN "emailSignIn" ELSE "mailboxSignIn")
  /\ UNCHANGED <<rec, rows, expired, codes, creds, agents, claimed, devCode,
                 nT, nC, nCr, nA, linkFor, codeFor, credFor, agentFor, spentT,
                 spentC, supT, supC, delAt, deadS, deadT, deadC, deadCr, bad>>

\* Any request with session s (the acts below each also check it).
UseSession(s) ==
  /\ LiveSess(s)
  /\ bad' = bad \cup UseBad(s)
  /\ MarkAny({"useSession", At("useSession", SessMember(s)),
              "useSession:" \o SessKind(s)})
  /\ UNCHANGED <<server, nT, nS, nC, nCr, nA, nB, linkFor, sessFor, codeFor,
                 credFor, agentFor, spentT, spentC, supT, supC, delAt, deadS,
                 deadT, deadC, deadCr, clean>>

(* ---------- Links (core.spthy MintOwnerLink, MintSelfLink, Expire,
   Extend, AcceptOut, AcceptSame, AcceptAdv) ---------- *)

\* invites.mint with an owner's session (any member), invites.mintSelf with
\* the member's own session. mintInvite drops the member's older rows of the
\* kind. The caller is checked again at the mint (callerLive).
MintLink(s, m, k) ==
  /\ On("links") /\ nT < MaxLinks
  /\ LiveSess(s) /\ rec[m]
  /\ IF k = "owner" THEN SessMember(s) \in Owners ELSE SessMember(s) = m
  /\ rows' = {x \in rows : ~(x[2] = m /\ x[3] = k
                         /\ "mintKeepsOlder" \notin Bugs
                         /\ ("mintKeepsExpired" \in Bugs => x[1] \notin expired))}
            \cup {<<nT + 1, m, k>>}
  /\ linkFor' = [linkFor EXCEPT ![nT + 1] = <<m, k>>]
  /\ supT' = supT \cup {t \in 1..nT : linkFor[t] = <<m, k>>}
  /\ bad' = bad \cup UseBad(s)
  /\ nT' = nT + 1
  /\ LET t == IF k = "owner" THEN "mintOwner" ELSE "mintSelf"
     IN MarkAny({t, At(t, m), t \o ":" \o SessKind(s),
                 At(t, m) \o ":" \o SessKind(s)})
  /\ UNCHANGED <<rec, expired, sess, codes, creds, agents, claimed, brM,
                 brCookie, devCode, nS, nC, nCr, nA, nB, sessFor, codeFor,
                 credFor, agentFor, spentT, spentC, supC, delAt, deadS, deadT,
                 deadC, deadCr, clean>>

Expire(t) ==
  /\ On("links") /\ t \notin expired /\ \E x \in rows : x[1] = t
  /\ expired' = expired \cup {t}
  /\ Mark("expire")
  /\ UNCHANGED <<rec, rows, sess, codes, creds, agents, claimed, brM, brCookie,
                 devCode, nT, nS, nC, nCr, nA, nB, ghost>>

\* extendRefusal: an owner row still there (not replaced, revoked or spent),
\* expired (or not: then the step changes nothing and is left out). Any
\* live owner session extends it.
Extend(s, t) ==
  /\ On("links") /\ t \in expired
  /\ LiveSess(s) /\ SessMember(s) \in Owners
  /\ \E x \in rows : x[1] = t /\ x[3] = "owner" /\ rec[x[2]]
  /\ expired' = expired \ {t}
  /\ bad' = bad \cup UseBad(s)
  /\ MarkAny({"extend", "extend:" \o SessKind(s)})
  /\ UNCHANGED <<rec, rows, sess, codes, creds, agents, claimed, brM, brCookie,
                 devCode, nT, nS, nC, nCr, nA, nB, linkFor, sessFor, codeFor,
                 credFor, agentFor, spentT, spentC, supT, supC, delAt, deadS,
                 deadT, deadC, deadCr, clean>>

\* A browser signed in as another member with a live session gets the
\* conflict page (handleAccept, inviteIdentityConflict).
Conflict(b, m) ==
  LiveSess(brCookie[b]) /\ brM[b] # m /\ "noConflictCheck" \notin Bugs

\* acceptInvite: the row is there and not expired, its member's record
\* exists; the row is spent and a session made. who: Anon (no browser),
\* NewBr (a new browser) or a browser number. A browser keeps one member, as
\* in core.spthy: one that is signed out and takes another member's link is
\* a new browser.
Accept(t, who) ==
  /\ On("links") /\ nS < MaxSess
  /\ \E x \in rows :
       /\ x[1] = t /\ t \notin expired /\ rec[x[2]]
       /\ who = NewBr => nB < MaxBrowsers
       /\ who \in 1..MaxBrowsers =>
            /\ who <= nB
            /\ ~Conflict(who, x[2])
            /\ LiveSess(brCookie[who]) \/ brM[who] = x[2]
       /\ rows' = IF "acceptKeepsRow" \in Bugs THEN rows ELSE rows \ {x}
       /\ NewSess(x[2], x[3])
       /\ sessFor' = [sessFor EXCEPT ![nS + 1] = x[2]]
       /\ CASE who = Anon -> UNCHANGED <<brM, brCookie, clean, nB>>
            [] who = NewBr -> SignInNewBrowser(x[2])
            [] OTHER ->
                 /\ brCookie' = [brCookie EXCEPT ![who] = nS + 1]
                 /\ clean' = [clean EXCEPT ![who] = @ \cup {nS + 1}]
                 /\ UNCHANGED <<brM, nB>>
       \* The claims of an accept: once (link_single_use), not replaced
       \* (replaced_link_dead), not made before a delete (deleted_links_dead),
       \* and a browser with a clean session of another member takes no link
       \* (no_session_swap).
       /\ bad' = bad
            \cup Flag(t \in spentT, "linkTwice")
            \cup Flag(t \in supT, "replacedLink")
            \cup Flag(t \in deadT, "deletedLink")
            \cup Flag(who \in 1..MaxBrowsers
                        /\ \E s0 \in clean[who] : sessFor[s0] # linkFor[t][1],
                      "sessionSwap")
       /\ LET kt == x[3] \o "@" \o x[2]
          IN MarkAny({IF who = Anon THEN "acceptAnon"
                      ELSE IF who = NewBr THEN "acceptNew" ELSE "acceptSame",
                      "accept:" \o kt}
                     \cup (IF who # Anon THEN {"acceptBrowser:" \o kt} ELSE {})
                     \cup (IF x[3] = "owner"
                              /\ \E t2 \in t + 1..nT : linkFor[t2] = <<x[2], "self">>
                           THEN {"acceptOwnerWithLaterSelf"} ELSE {}))
  /\ spentT' = spentT \cup {t}
  /\ nS' = nS + 1
  /\ UNCHANGED <<rec, expired, codes, creds, agents, claimed, devCode, nT, nC,
                 nCr, nA, linkFor, codeFor, credFor, agentFor, spentC, supT,
                 supC, delAt, deadS, deadT, deadC, deadCr>>

(* ---------- Agents and pairing codes (core.spthy CreateAgent,
   MintCodeSession, MintCodeAgent, ExpireCode, RedeemDevice, RedeemAdv,
   UseCredAdv, RevokeCred) ---------- *)

CreateAgent(s) ==
  /\ On("codes") /\ nA < MaxAgents /\ LiveSess(s)
  /\ agents' = agents \cup {<<nA + 1, SessMember(s)>>}
  /\ agentFor' = [agentFor EXCEPT ![nA + 1] = SessMember(s)]
  /\ bad' = bad \cup UseBad(s)
  /\ nA' = nA + 1
  /\ Mark("createAgent")
  /\ UNCHANGED <<rec, rows, expired, sess, codes, creds, claimed, brM,
                 brCookie, devCode, nT, nS, nC, nCr, nB, linkFor, sessFor,
                 codeFor, credFor, spentT, spentC, supT, supC, delAt, deadS,
                 deadT, deadC, deadCr, clean>>

\* browser.pair and computer.pair: one code per member per store, a new one
\* voids the old (PairingCodes.issue); the caller is checked again at the
\* mint (callerLive). by: <<"session", s>> or <<"agent", a>> (an agent mints
\* for its manager). toDevice: the code goes to an honest device of the
\* member (else to whoever asked).
MintCode(m, store, by, toDevice) ==
  /\ On("codes") /\ nC < MaxCodes /\ rec[m]
  /\ \/ by[1] = "session" /\ LiveSess(by[2]) /\ SessMember(by[2]) = m
     \/ by[1] = "agent" /\ <<by[2], m>> \in agents
     \/ by[1] = "agent" /\ "agentMintsAny" \in Bugs
        /\ \E x \in agents : x[1] = by[2]
  /\ codes' = {x \in codes : ~(x[2] = m /\ x[3] = store
                               /\ "issueKeepsOlder" \notin Bugs)}
                \cup {<<nC + 1, m, store>>}
  /\ devCode' = IF toDevice THEN devCode \cup {nC + 1} ELSE devCode
  /\ codeFor' = [codeFor EXCEPT ![nC + 1] = <<m, store>>]
  /\ supC' = supC \cup {c \in 1..nC : codeFor[c] = <<m, store>>}
  \* agent_mints_for_manager: an agent mints only for a member it was made
  \* for.
  /\ bad' = bad
       \cup (IF by[1] = "session" THEN UseBad(by[2]) ELSE {})
       \cup Flag(by[1] = "agent" /\ ~\E a \in 1..nA : agentFor[a] = m,
                 "agentOtherMember")
  /\ nC' = nC + 1
  /\ LET t == IF by[1] = "session" THEN "mintCodeSession" ELSE "mintCodeAgent"
     IN MarkAny({t} \cup (IF toDevice THEN {t \o ":dev"} ELSE {}))
  /\ UNCHANGED <<rec, rows, expired, sess, creds, agents, claimed, brM,
                 brCookie, nT, nS, nCr, nA, nB, linkFor, sessFor, credFor,
                 agentFor, spentT, spentC, supT, delAt, deadS, deadT,
                 deadC, deadCr, clean>>

ExpireCode(c) ==
  /\ On("codes") /\ \E x \in codes : x[1] = c
  /\ codes' = {x \in codes : x[1] # c}
  /\ Mark("expireCode")
  /\ UNCHANGED <<rec, rows, expired, sess, creds, agents, claimed, brM,
                 brCookie, devCode, nT, nS, nC, nCr, nA, nB, ghost>>

\* PairingCodes.redeem: the entry is there (not replaced, expired or
\* revoked), memberExists; it is deleted and a credential made for the
\* code's member. device: an honest device pastes a code it was given
\* (core.spthy RedeemDevice), else anyone (RedeemAdv).
Redeem(c, device) ==
  /\ On("codes") /\ nCr < MaxCreds
  /\ device => c \in devCode
  /\ \E x \in codes :
       /\ x[1] = c /\ rec[x[2]]
       /\ codes' = IF "redeemKeepsCode" \in Bugs THEN codes ELSE codes \ {x}
       \* bound: the member the credential is made for (core.spthy
       \* Redeem(c, m, cr)). Mutant redeemBindsOther binds another member.
       /\ LET bound == IF "redeemBindsOther" \in Bugs
                       THEN CHOOSE o \in M : o # x[2] ELSE x[2]
          IN /\ creds' = creds \cup {<<nCr + 1, bound, x[3]>>}
             \* The claims of a redeem: once (code_single_use), not replaced
             \* (replaced_code_dead), not minted before a delete
             \* (deleted_codes_dead_before_record), and bound to the member
             \* the code was minted for (pairing_binds_minter; for an honest
             \* device, honest_device_paired_to_minter).
             /\ bad' = bad
                  \cup Flag(c \in spentC, "codeTwice")
                  \cup Flag(c \in supC, "replacedCode")
                  \cup Flag(c \in deadC, "deletedCode")
                  \cup Flag(bound # codeFor[c][1], "pairedOtherMember")
                  \cup Flag(device /\ bound # codeFor[c][1], "devicePairedOther")
       /\ credFor' = [credFor EXCEPT ![nCr + 1] = codeFor[c][1]]
  /\ spentC' = spentC \cup {c}
  /\ nCr' = nCr + 1
  /\ MarkAny({IF device THEN "redeemDevice" ELSE "redeemAnon"}
             \cup (IF codeFor[c][2] = "browser"
                     /\ \E c2 \in c + 1..nC : codeFor[c2] = <<codeFor[c][1], "computer">>
                   THEN {"redeem:browserAfterComputer"} ELSE {}))
  /\ UNCHANGED <<rec, rows, expired, sess, agents, claimed, brM, brCookie,
                 devCode, nT, nS, nC, nA, nB, linkFor, sessFor, codeFor,
                 agentFor, spentT, supT, supC, delAt, deadS, deadT, deadC,
                 deadCr, clean>>

\* A request with a device credential: it is there and its member exists.
UseCred(cr) ==
  /\ On("codes")
  /\ \E x \in creds : x[1] = cr /\ rec[x[2]]
  \* deleted_devices_dead_before_record: a device paired before a delete
  \* is not used after its Evict.
  /\ bad' = bad \cup Flag(cr \in deadCr, "deletedDevice")
  /\ Mark("useCred")
  /\ UNCHANGED <<server, nT, nS, nC, nCr, nA, nB, linkFor, sessFor, codeFor,
                 credFor, agentFor, spentT, spentC, supT, supC, delAt, deadS,
                 deadT, deadC, deadCr, clean>>

RevokeCred(cr) ==
  /\ On("codes") /\ \E x \in creds : x[1] = cr
  /\ creds' = {x \in creds : x[1] # cr}
  /\ Mark("revokeCred")
  /\ UNCHANGED <<rec, rows, expired, sess, codes, agents, claimed, brM,
                 brCookie, devCode, nT, nS, nC, nCr, nA, nB, ghost>>

Steps ==
  \/ \E m \in M : DeleteUser(m) \/ Evict(m) \/ Restore(m) \/ Revoke(m)
  \/ \E s \in 1..nS : RevokeSession(s) \/ UseSession(s) \/ CreateAgent(s)
  \/ \E o \in Owners : Claim(o)
  \/ \E m \in M, browser \in BOOLEAN : EmailSignIn(m, browser)
  \/ \E s \in 1..nS, m \in M, k \in Kinds : MintLink(s, m, k)
  \/ \E t \in 1..nT : Expire(t)
  \/ \E s \in 1..nS, t \in 1..nT : Extend(s, t)
  \/ \E t \in 1..nT, who \in {Anon, NewBr} \cup 1..nB : Accept(t, who)
  \/ \E m \in M, store \in Stores, toDevice \in BOOLEAN :
       \/ \E s \in 1..nS : MintCode(m, store, <<"session", s>>, toDevice)
       \/ \E a \in 1..nA : MintCode(m, store, <<"agent", a>>, toDevice)
  \/ \E c \in 1..nC : ExpireCode(c) \/ Redeem(c, TRUE) \/ Redeem(c, FALSE)
  \/ \E cr \in 1..nCr : UseCred(cr) \/ RevokeCred(cr)

Next ==
  /\ step < MaxSteps /\ step' = step + 1
  /\ Steps

Spec == Init /\ [][Next]_vars

(* ---------- Claims: one per core.spthy lemma that moved here ---------- *)

\* link_single_use: each link works once.
LinkSingleUse == "linkTwice" \notin bad
\* code_single_use: each pairing code works once.
CodeSingleUse == "codeTwice" \notin bad
\* replaced_link_dead: a newer link of the same member and kind ends the
\* older one, also after an Extend.
ReplacedLinkDead == "replacedLink" \notin bad
\* replaced_code_dead: a newer code of the same member and store ends the
\* older one.
ReplacedCodeDead == "replacedCode" \notin bad
\* deleted_sessions_dead, deleted_links_dead: a session or link made for m
\* before a DeleteUser(m) is not used after the Evict(m) that follows it
\* with no Restore(m) between, also after a later Restore.
DeletedSessionsDead == "deletedSession" \notin bad
DeletedLinksDead == "deletedLink" \notin bad
\* deleted_codes_dead_before_record, deleted_devices_dead_before_record: the
\* same for codes and devices. Stronger than the lemmas: they also ask for a
\* Restore between the Evict and the use (only to guide Tamarin); here any
\* use after the Evict counts.
DeletedCodesDead == "deletedCode" \notin bad
DeletedDevicesDead == "deletedDevice" \notin bad
\* pairing_binds_minter (and helper_code_minted): a redeem binds the device
\* to the member the code was minted for.
PairingBindsMinter == "pairedOtherMember" \notin bad
\* honest_device_paired_to_minter: an honest device that pasted a code is
\* paired to the member the code was minted for.
HonestDevicePaired == "devicePairedOther" \notin bad
\* agent_mints_for_manager: an agent mints a code only for a member an
\* agent was made for.
AgentMintsForManager == "agentOtherMember" \notin bad
\* no_session_swap: a browser signed in as m1 with session s0 takes no link
\* of another member while no RevokeSession(s0), and no Revoke, Evict or
\* DeleteUser of m1 since that sign-in, came.
NoSessionSwap == "sessionSwap" \notin bad

\* The witness: TLC must report it violated once a run meets every tag of
\* Watch in order.
W == seen < Cardinality(Watch)

TypeOK ==
  /\ rec \in [M -> BOOLEAN]
  /\ step \in 0..MaxSteps
  /\ bad \subseteq {"linkTwice", "codeTwice", "replacedLink", "replacedCode",
                    "deletedSession", "deletedLink", "deletedCode",
                    "deletedDevice", "pairedOtherMember", "devicePairedOther",
                    "agentOtherMember", "sessionSwap"}
=============================================================================
