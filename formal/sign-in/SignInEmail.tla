---------------------------- MODULE SignInEmail ----------------------------
(***************************************************************************)
(* The email.spthy claims that need no network attacker: each link works   *)
(* once, a newer one ends the older one, a link bound to an address works  *)
(* only while its member holds that address, a confirmation confirms the   *)
(* current address through a link mailed to it, and a signed-in browser    *)
(* takes no other member's link and only confirms with a confirm link. A   *)
(* wall link's code signs in only the browser that asked for it, once with *)
(* the link, and not after a restart (the binding is in memory). The       *)
(* rules are email.spthy's, with the attacker's knowledge left out: anyone *)
(* can open any link and use any session at any time, which only adds      *)
(* traces. See formal/sign-in/README.md.                                   *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, Sequences, TLC

CONSTANTS
  Owners,       \* the owner records
  Others,       \* the other members
  Addrs,        \* email addresses
  Bugs,         \* defects put back (mutants)
  Watch,        \* the tags a witness watches, as "<n>#<tag>" ({}: none)
  MaxSteps, MaxLinks, MaxSess, MaxBrowsers

None == "none"
M == Owners \cup Others
Anon == -1   \* a link opened with no browser
NewBr == 0   \* a link opened in a new browser

VARIABLES
  \* Server state (what the code keeps).
  email,     \* m -> <<address, confirmed>> or <<None, FALSE>> (member-emails)
  signedIn,  \* m -> the member signed in once (not pendingSignIn)
  rows,      \* link rows <<t, m, k, address or None>> (the address hash)
  sess,      \* session rows <<s, m, k>>
  wall,      \* wall requests <<address, pending>> the mail job has not run yet
  bind,      \* t -> the pending value of the browser that asked, 0: none
             \* (codeBindings, in memory: a restart clears it)
  brPend,    \* each browser's pending cookie, 0: none
  nP,        \* pending value counter
  claimed,   \* the setup claim ran
  brM, brCookie,  \* each browser's member and session cookie
  nT, nS, nB,     \* id counters
  \* Ghost state for the claims, set only from action parameters and other
  \* ghost state (never read from the server state above).
  linkFor,   \* t -> <<m, k>> the link was minted for
  boundTo,   \* t -> the address the link was bound to, or None
  mailedTo,  \* t -> the address the link was mailed to, or None
  sessFor,   \* s -> the member the session was made for
  addrOf,    \* m -> the address of the last SetEmail(m, ...), None at first
  confSince, \* m -> a ConfirmEmail of addrOf[m] came after that SetEmail
  gSignIn,   \* m -> a SignIn(m) happened
  spentAcc, spentConf,  \* links accepted, links used by a confirm-only
  supT,      \* links a newer one of the same member and kind ended
  killed,    \* bound links an address change to another address ended
  clean,     \* b -> the session b holds, while it is not revoked
  askedBy,   \* p -> the browser that made the wall request of pending p
  rowAsk,    \* t -> the browser that asked for wall link t, 0: none
  epoch,     \* restarts so far
  rowEpoch,  \* t -> the restarts before link t was minted
  bad,       \* the claims a step broke (one tag per claim)
  seen,      \* how many tags of Watch the run saw, in order
  step       \* steps taken (MaxSteps bounds a run)

server == <<email, signedIn, rows, sess, wall, claimed, brM, brCookie>>
code == <<bind, brPend, nP, askedBy, rowAsk, epoch, rowEpoch>>
ghost == <<linkFor, boundTo, mailedTo, sessFor, addrOf, confSince, gSignIn,
           spentAcc, spentConf, supT, killed, clean, bad>>
vars == <<server, code, nT, nS, nB, ghost, seen, step>>

Init ==
  /\ email = [m \in M |-> <<None, FALSE>>]
  /\ signedIn = [m \in M |-> FALSE]
  /\ rows = {} /\ sess = {} /\ wall = {} /\ claimed = FALSE
  /\ brM = [b \in 1..MaxBrowsers |-> None]
  /\ brCookie = [b \in 1..MaxBrowsers |-> 0]
  /\ nT = 0 /\ nS = 0 /\ nB = 0
  /\ bind = [t \in 1..MaxLinks |-> 0]
  /\ brPend = [b \in 1..MaxBrowsers |-> 0]
  /\ nP = 0
  /\ askedBy = [p \in 1..MaxSteps |-> 0]
  /\ rowAsk = [t \in 1..MaxLinks |-> 0]
  /\ epoch = 0
  /\ rowEpoch = [t \in 1..MaxLinks |-> 0]
  /\ linkFor = [t \in 1..MaxLinks |-> <<None, None>>]
  /\ boundTo = [t \in 1..MaxLinks |-> None]
  /\ mailedTo = [t \in 1..MaxLinks |-> None]
  /\ sessFor = [s \in 1..MaxSess |-> None]
  /\ addrOf = [m \in M |-> None]
  /\ confSince = [m \in M |-> FALSE]
  /\ gSignIn = [m \in M |-> FALSE]
  /\ spentAcc = {} /\ spentConf = {} /\ supT = {} /\ killed = {}
  /\ clean = [b \in 1..MaxBrowsers |-> {}]
  /\ bad = {} /\ seen = 0 /\ step = 0

\* Witness tags: a step marks the tags in T, and seen counts the tags of
\* Watch ("1#claim", "2#useSession") met in order (other steps may come between them). A tag names a
\* branch ("acceptNew"), or adds a member, a kind or a condition to it.
MarkAny(T) ==
  seen' = IF \E t \in T : ToString(seen + 1) \o "#" \o t \in Watch
          THEN seen + 1 ELSE seen
Mark(t) == MarkAny({t})
Flag(cond, tag) == IF cond THEN {tag} ELSE {}

LiveSess(s) == \E x \in sess : x[1] = s
SessMember(s) == (CHOOSE x \in sess : x[1] = s)[2]

\* The bound links of m minted so far, by the ghost record.
BoundLinksOf(m) == {t \in 1..nT : linkFor[t][1] = m /\ boundTo[t] # None}

(* ---------- Member email (email.spthy SetEmailFirst, SetEmailSignedIn,
   RemoveEmail). Owner moves are free: any owner, at any time. A change
   drops the member's unused rows bound to an address
   (revokeAddressBoundInvites). ---------- *)

\* The rows left after an address change of m.
RowsAfterChange(m) ==
  IF "changeKeepsRows" \in Bugs THEN rows
  ELSE {x \in rows : ~(x[2] = m /\ x[4] # None)}

\* The ghost side of SetEmail(m, a): the links bound to another address
\* die, and no confirmation of the new address yet.
GhostSetEmail(m, a) ==
  /\ addrOf' = [addrOf EXCEPT ![m] = a]
  /\ confSince' = [confSince EXCEPT ![m] = FALSE]
  /\ killed' = killed \cup {t \in BoundLinksOf(m) : boundTo[t] # a}
  /\ UNCHANGED code

\* setMemberEmail with a new address. A member who signed in before gets a
\* confirm link at it (mintInvite drops the older confirm row).
SetEmail(m, a) ==
  /\ email[m][1] # a
  /\ IF ~signedIn[m]
     THEN /\ rows' = RowsAfterChange(m)
          /\ UNCHANGED <<nT, linkFor, boundTo, mailedTo, supT>>
          /\ MarkAny({"setEmailFirst", "setEmail@" \o m \o ":" \o a})
     ELSE /\ nT < MaxLinks
          /\ rows' = {x \in RowsAfterChange(m) : ~(x[2] = m /\ x[3] = "confirm")}
                       \cup {<<nT + 1, m, "confirm", a>>}
          /\ linkFor' = [linkFor EXCEPT ![nT + 1] = <<m, "confirm">>]
          /\ boundTo' = [boundTo EXCEPT ![nT + 1] = a]
          /\ mailedTo' = [mailedTo EXCEPT ![nT + 1] = a]
          /\ supT' = supT \cup {t \in 1..nT : linkFor[t] = <<m, "confirm">>}
          /\ nT' = nT + 1
          /\ MarkAny({"setEmailSignedIn", "setEmail@" \o m \o ":" \o a})
  /\ email' = [email EXCEPT ![m] =
                <<a, "setEmailKeepsConfirmed" \in Bugs /\ email[m][2]>>]
  /\ GhostSetEmail(m, a)
  /\ UNCHANGED <<signedIn, sess, wall, claimed, brM, brCookie, nS, nB, sessFor,
                 gSignIn, spentAcc, spentConf, clean, bad>>

RemoveEmail(m) ==
  /\ email[m][1] # None
  /\ email' = [email EXCEPT ![m] = <<None, FALSE>>]
  /\ rows' = RowsAfterChange(m)
  /\ GhostSetEmail(m, None)
  /\ Mark("removeEmail")
  /\ UNCHANGED <<signedIn, sess, wall, claimed, brM, brCookie, nT, nS, nB,
                 linkFor, boundTo, mailedTo, sessFor, gSignIn, spentAcc,
                 spentConf, supT, clean, bad>>
  /\ UNCHANGED code

(* ---------- Sessions ---------- *)

SignInNewBrowser(m) ==
  /\ brM' = [brM EXCEPT ![nB + 1] = m]
  /\ brCookie' = [brCookie EXCEPT ![nB + 1] = nS + 1]
  /\ clean' = [clean EXCEPT ![nB + 1] = {nS + 1}]
  /\ nB' = nB + 1

Claim(o) ==
  /\ ~claimed /\ nS < MaxSess /\ nB < MaxBrowsers
  /\ claimed' = TRUE
  /\ sess' = sess \cup {<<nS + 1, o, "claim">>}
  /\ signedIn' = [signedIn EXCEPT ![o] = TRUE]
  /\ sessFor' = [sessFor EXCEPT ![nS + 1] = o]
  /\ gSignIn' = [gSignIn EXCEPT ![o] = TRUE]
  /\ SignInNewBrowser(o)
  /\ nS' = nS + 1
  /\ Mark("claim")
  /\ UNCHANGED <<email, rows, wall, nT, linkFor, boundTo, mailedTo, addrOf,
                 confSince, spentAcc, spentConf, supT, killed, bad>>
  /\ UNCHANGED code

RevokeSession(s) ==
  /\ LiveSess(s)
  /\ sess' = {x \in sess : x[1] # s}
  /\ clean' = [b \in 1..MaxBrowsers |-> clean[b] \ {s}]
  /\ Mark("revokeSession")
  /\ UNCHANGED <<email, signedIn, rows, wall, claimed, brM, brCookie, nT, nS,
                 nB, linkFor, boundTo, mailedTo, sessFor, addrOf, confSince,
                 gSignIn, spentAcc, spentConf, supT, killed, bad>>
  /\ UNCHANGED code

(* ---------- Links (email.spthy MintOwnerLink, MintOwnerMailedLink,
   WallRequest, WallConfirmed, WallFirst). mintInvite drops the member's
   older rows of the kind. ---------- *)

\* A new row t = nT + 1 of m, kind k, bound to a (or None), mailed to mail.
NewRow(m, k, a, mail) ==
  /\ nT < MaxLinks
  /\ rows' = {x \in rows : ~(x[2] = m /\ x[3] = k /\ "mintKeepsOlder" \notin Bugs)}
            \cup {<<nT + 1, m, k, a>>}
  /\ linkFor' = [linkFor EXCEPT ![nT + 1] = <<m, k>>]
  /\ boundTo' = [boundTo EXCEPT ![nT + 1] = a]
  /\ mailedTo' = [mailedTo EXCEPT ![nT + 1] = mail]
  /\ supT' = supT \cup {t \in 1..nT : linkFor[t] = <<m, k>>}
  /\ nT' = nT + 1

\* invites.mint with an owner's session; the URL goes to whoever asked.
MintOwnerLink(s, m) ==
  /\ LiveSess(s) /\ SessMember(s) \in Owners
  \* Mutant ownerLinkBound: the link is bound to the member's address but
  \* not mailed to it.
  /\ NewRow(m, "owner", IF "ownerLinkBound" \in Bugs THEN email[m][1] ELSE None,
            None)
  /\ Mark("mintOwner")
  /\ UNCHANGED <<email, signedIn, sess, wall, claimed, brM, brCookie, nS, nB,
                 sessFor, addrOf, confSince, gSignIn, spentAcc, spentConf,
                 killed, clean, bad>>
  /\ UNCHANGED code

\* New member's mailed owner link: to a member who never signed in, bound
\* to the address and mailed to it.
MintOwnerMailedLink(m) ==
  /\ email[m][1] # None /\ ~signedIn[m]
  /\ NewRow(m, "owner", email[m][1], email[m][1])
  /\ Mark("mintOwnerMailed")
  /\ UNCHANGED <<email, signedIn, sess, wall, claimed, brM, brCookie, nS, nB,
                 sessFor, addrOf, confSince, gSignIn, spentAcc, spentConf,
                 killed, clean, bad>>
  /\ UNCHANGED code

\* POST /auth/email-link: anyone, any address, from a browser (a new one
\* or one the run has); the answer sets a new pending cookie in it
\* (handleEmailLinkRequest).
WallRequest(a, who) ==
  /\ nP < MaxSteps
  /\ who = NewBr => nB < MaxBrowsers
  /\ who # NewBr => who \in 1..nB
  /\ LET b == IF who = NewBr THEN nB + 1 ELSE who
     IN /\ brPend' = [brPend EXCEPT ![b] = nP + 1]
        /\ askedBy' = [askedBy EXCEPT ![nP + 1] = b]
        /\ nB' = IF who = NewBr THEN nB + 1 ELSE nB
  /\ wall' = wall \cup {<<a, nP + 1>>}
  /\ nP' = nP + 1
  /\ Mark("wallRequest")
  /\ UNCHANGED <<email, signedIn, rows, sess, claimed, brM, brCookie, nT, nS,
                 bind, rowAsk, epoch, rowEpoch, ghost>>

\* The mail job: a member holds the address, confirmed (WallConfirmed) or
\* never signed in (WallFirst); an email row bound to it, mailed to it. The
\* row's code binding holds the request's pending value (mintInvite).
WallMint(a, p, m) ==
  /\ <<a, p>> \in wall /\ email[m][1] = a
  /\ email[m][2] \/ ~signedIn[m]
  /\ wall' = wall \ {<<a, p>>}
  /\ NewRow(m, "email", a, a)
  /\ bind' = [bind EXCEPT ![nT + 1] = p]
  /\ rowAsk' = [rowAsk EXCEPT ![nT + 1] = askedBy[p]]
  /\ rowEpoch' = [rowEpoch EXCEPT ![nT + 1] = epoch]
  /\ Mark(IF email[m][2] THEN "wallConfirmed" ELSE "wallFirst")
  /\ UNCHANGED <<email, signedIn, sess, claimed, brM, brCookie, nS, nB,
                 sessFor, addrOf, confSince, gSignIn, spentAcc, spentConf,
                 killed, clean, bad, brPend, nP, askedBy, epoch>>

\* A server restart: the code bindings (memory) and the queued mail jobs go
\* (stopEmailSignInQueue). Rows, sessions and cookies stay.
Restart ==
  /\ bind' = IF "restartKeepsBinding" \in Bugs THEN bind
             ELSE [t \in 1..MaxLinks |-> 0]
  /\ wall' = {}
  /\ epoch' = epoch + 1
  /\ Mark("restart")
  /\ UNCHANGED <<email, signedIn, rows, sess, claimed, brM, brCookie, nT, nS,
                 nB, brPend, nP, askedBy, rowAsk, rowEpoch, ghost>>

(* ---------- Opening a link (email.spthy AcceptUnbound, AcceptBound,
   AcceptConfirming, ConfirmOnly, each with its attacker twin) ---------- *)

\* The ghost side of ConfirmEmail(m, a).
GhostConfirm(m, a) ==
  confSince' = [confSince EXCEPT ![m] = confSince[m] \/ addrOf[m] = a]

\* The claims of a link use (accept or confirm-only) of row x, by browser
\* who: replaced_link_dead, address_bound, address_change_kills_links, and
\* no_session_swap (a browser with a clean session of another member).
UseClaims(x, who) ==
  LET t == x[1] IN
       Flag(t \in supT, "replacedLink")
  \cup Flag(boundTo[t] # None /\ addrOf[linkFor[t][1]] # boundTo[t],
            "addressBound")
  \cup Flag(t \in killed, "addressChangeLink")
  \cup Flag(who \in 1..MaxBrowsers
              /\ \E s0 \in clean[who] : sessFor[s0] # linkFor[t][1],
            "sessionSwap")

\* The claims of a ConfirmEmail(m, a) through row x: the address is m's
\* current one (confirm_current_address) and the link was mailed to it
\* (confirm_needs_mailbox).
ConfirmClaims(x) ==
       Flag(addrOf[x[2]] # x[4], "confirmOtherAddress")
  \cup Flag(mailedTo[x[1]] # x[4], "confirmNotMailed")

\* A browser signed in as another member with a live session gets the
\* conflict page; one signed in as the member with a confirm row only
\* confirms (handleAccept, confirmEmailInvite).
Conflict(b, m) ==
  LiveSess(brCookie[b]) /\ brM[b] # m /\ "noConflictCheck" \notin Bugs
SignedInAs(b, m) == LiveSess(brCookie[b]) /\ brM[b] = m

\* acceptInvite on row x: unbound, or bound to the member's current address
\* (addressStillHeld) and usable (emailLinkUsable for an email row). A
\* confirm row, or any bound row of a member who never signed in, also
\* confirms the address. A browser keeps one member: one that is signed out
\* and takes another member's link is a new browser.
Accept(t, who) ==
  /\ nS < MaxSess
  /\ \E x \in rows :
       /\ x[1] = t
       /\ who = NewBr => nB < MaxBrowsers
       /\ who \in 1..MaxBrowsers =>
            /\ who <= nB /\ ~Conflict(who, x[2])
            /\ ~(SignedInAs(who, x[2]) /\ x[3] = "confirm"
                 /\ "confirmMakesSession" \notin Bugs)
            /\ LiveSess(brCookie[who]) \/ brM[who] = x[2]
       /\ LET m == x[2]
              confirming == x[4] # None /\ (x[3] = "confirm" \/ ~signedIn[m])
          IN /\ x[4] # None =>
                  /\ email[m][1] = x[4] \/ "acceptIgnoresAddress" \in Bugs
                  /\ confirming \/ x[3] = "owner" \/ email[m][2]
                     \/ "acceptIgnoresUsable" \in Bugs
             /\ rows' = IF "acceptKeepsRow" \in Bugs THEN rows ELSE rows \ {x}
             /\ sess' = sess \cup {<<nS + 1, m, x[3]>>}
             /\ signedIn' = [signedIn EXCEPT ![m] = TRUE]
             /\ email' = IF confirming THEN [email EXCEPT ![m][2] = TRUE]
                         ELSE email
             /\ sessFor' = [sessFor EXCEPT ![nS + 1] = m]
             /\ gSignIn' = [gSignIn EXCEPT ![m] = TRUE]
             /\ IF confirming THEN GhostConfirm(m, x[4])
                ELSE UNCHANGED confSince
             /\ CASE who = Anon -> UNCHANGED <<brM, brCookie, clean, nB>>
                  [] who = NewBr -> SignInNewBrowser(m)
                  [] OTHER ->
                       \* The new cookie replaces the old one. email.spthy
                       \* has no accept in a signed-in browser, so there a
                       \* browser holds one session.
                       /\ brCookie' = [brCookie EXCEPT ![who] = nS + 1]
                       /\ clean' = [clean EXCEPT ![who] = {nS + 1}]
                       /\ UNCHANGED <<brM, nB>>
             \* link_single_use, confirm_single_use, email_link_matchable,
             \* confirm_in_signed_in_browser_only_confirms (a browser with a
             \* clean session of m opens m's confirm link: no session).
             /\ bad' = bad \cup UseClaims(x, who)
                  \cup Flag(t \in spentAcc, "linkTwice")
                  \cup Flag(t \in spentConf, "confirmTwice")
                  \cup Flag(linkFor[t][2] = "email" /\ boundTo[t] # None
                              /\ ~(addrOf[m] = boundTo[t] /\ confSince[m])
                              /\ gSignIn[m],
                            "emailLinkUnmatched")
                  \cup Flag(who \in 1..MaxBrowsers /\ linkFor[t][2] = "confirm"
                              /\ \E s0 \in clean[who] : sessFor[s0] = m,
                            "confirmMadeSession")
                  \cup (IF confirming THEN ConfirmClaims(x) ELSE {})
             /\ MarkAny({IF who = Anon THEN "acceptAnon"
                         ELSE IF who = NewBr THEN "acceptNew" ELSE "acceptSame"}
                  \cup (IF x[4] # None THEN {"accept:bound"} ELSE {})
                  \cup (IF x[3] = "owner" /\ x[4] # None /\ confirming
                        THEN {"accept:owner:confirming"} ELSE {})
                  \cup (IF who = Anon THEN {}
                        ELSE {"acceptBrowser:" \o x[3]}
                             \cup (IF x[3] = "email"
                                   THEN {IF gSignIn[m] THEN "acceptBrowser:email:signedIn"
                                         ELSE "acceptBrowser:email:first"}
                                   ELSE {})))
  /\ spentAcc' = spentAcc \cup {t}
  /\ nS' = nS + 1
  /\ UNCHANGED <<wall, claimed, nT, linkFor, boundTo, mailedTo, addrOf,
                 spentConf, supT, killed, code>>

\* confirmEmailInvite: a confirm row opened in browser b signed in as its
\* member; the member still holds the address. No session.
ConfirmOnly(t, b) ==
  /\ b \in 1..nB
  /\ \E x \in rows :
       /\ x[1] = t /\ x[3] = "confirm" /\ SignedInAs(b, x[2])
       /\ email[x[2]][1] = x[4] \/ "confirmOnlyIgnoresAddress" \in Bugs
       /\ rows' = IF "confirmOnlyKeepsRow" \in Bugs THEN rows ELSE rows \ {x}
       /\ email' = [email EXCEPT ![x[2]][2] = TRUE]
       /\ GhostConfirm(x[2], x[4])
       /\ bad' = bad \cup UseClaims(x, b) \cup ConfirmClaims(x)
            \cup Flag(t \in spentAcc \cup spentConf, "confirmTwice")
  /\ spentConf' = spentConf \cup {t}
  /\ Mark("confirmOnly")
  /\ UNCHANGED <<signedIn, sess, wall, claimed, brM, brCookie, nT, nS, nB,
                 linkFor, boundTo, mailedTo, sessFor, addrOf, gSignIn,
                 spentAcc, supT, killed, clean>>
  /\ UNCHANGED code

\* acceptEmailCode: the code of row t typed in browser b. The row's code
\* binding holds b's pending value; the row is a live wall row of the
\* member's current address, usable as for the link; a browser signed in as
\* another member gets the conflict page (checked after the code). The
\* accept is the link's (acceptRow): it spends the row, so code and link
\* work once together. Anyone may know the code (the attacker's knowledge is
\* left out); the claims are about the browser and the row.
AcceptCode(t, b) ==
  /\ nS < MaxSess /\ b \in 1..nB
  /\ bind[t] # 0
  /\ brPend[b] = bind[t] \/ "codeIgnoresPending" \in Bugs
  /\ \E x \in rows :
       /\ x[1] = t /\ x[3] = "email"
       /\ ~(Conflict(b, x[2]) /\ "codeNoConflictCheck" \notin Bugs)
       /\ LET m == x[2]
              confirming == ~signedIn[m]
          IN /\ email[m][1] = x[4] \/ "codeIgnoresAddress" \in Bugs
             /\ confirming \/ email[m][2]
             /\ rows' = IF "codeKeepsRow" \in Bugs THEN rows ELSE rows \ {x}
             /\ sess' = sess \cup {<<nS + 1, m, "email">>}
             /\ signedIn' = [signedIn EXCEPT ![m] = TRUE]
             /\ email' = IF confirming THEN [email EXCEPT ![m][2] = TRUE]
                         ELSE email
             /\ sessFor' = [sessFor EXCEPT ![nS + 1] = m]
             /\ gSignIn' = [gSignIn EXCEPT ![m] = TRUE]
             /\ IF confirming THEN GhostConfirm(m, x[4])
                ELSE UNCHANGED confSince
             /\ brM' = [brM EXCEPT ![b] = m]
             /\ brCookie' = [brCookie EXCEPT ![b] = nS + 1]
             /\ clean' = [clean EXCEPT ![b] = {nS + 1}]
             \* The claims of a link use, and code_in_asking_browser,
             \* code_after_restart.
             /\ bad' = bad \cup UseClaims(x, b)
                  \cup Flag(t \in spentAcc, "linkTwice")
                  \cup Flag(boundTo[t] # None
                              /\ ~(addrOf[m] = boundTo[t] /\ confSince[m])
                              /\ gSignIn[m],
                            "emailLinkUnmatched")
                  \cup Flag(rowAsk[t] # b, "codeOtherBrowser")
                  \cup Flag(rowEpoch[t] # epoch, "codeAfterRestart")
                  \cup (IF confirming THEN ConfirmClaims(x) ELSE {})
             /\ MarkAny({"acceptCode",
                         IF gSignIn[m] THEN "acceptCode:signedIn"
                         ELSE "acceptCode:first"})
  /\ brPend' = [brPend EXCEPT ![b] = 0]
  /\ spentAcc' = spentAcc \cup {t}
  /\ nS' = nS + 1
  /\ UNCHANGED <<wall, claimed, nT, nB, linkFor, boundTo, mailedTo, addrOf,
                 spentConf, supT, killed, bind, nP, askedBy, rowAsk, epoch,
                 rowEpoch>>

Steps ==
  \/ \E m \in M, a \in Addrs : SetEmail(m, a)
  \/ \E m \in M, a \in Addrs, p \in 1..nP : WallMint(a, p, m)
  \/ \E m \in M : RemoveEmail(m) \/ MintOwnerMailedLink(m)
  \/ \E o \in Owners : Claim(o)
  \/ \E s \in 1..nS : RevokeSession(s)
  \/ \E s \in 1..nS, m \in M : MintOwnerLink(s, m)
  \/ \E a \in Addrs, who \in {NewBr} \cup 1..nB : WallRequest(a, who)
  \/ \E t \in 1..nT, b \in 1..nB : AcceptCode(t, b)
  \/ Restart
  \/ \E t \in 1..nT, who \in {Anon, NewBr} \cup 1..nB : Accept(t, who)
  \/ \E t \in 1..nT, b \in 1..nB : ConfirmOnly(t, b)

Next ==
  /\ step < MaxSteps /\ step' = step + 1
  /\ Steps

Spec == Init /\ [][Next]_vars

(* ---------- Claims: one per email.spthy lemma that moved here ---------- *)

\* link_single_use: each link is accepted once.
LinkSingleUse == "linkTwice" \notin bad
\* confirm_single_use: a confirm-only uses its link once, and a link used
\* by a confirm-only is never accepted (in either order).
ConfirmSingleUse == "confirmTwice" \notin bad
\* replaced_link_dead: a newer link of the same member and kind ends the
\* older one, for an accept and a confirm-only.
ReplacedLinkDead == "replacedLink" \notin bad
\* address_bound: a link bound to address a is used (accept or confirm-only)
\* only while the last SetEmail of its member set a.
AddressBound == "addressBound" \notin bad
\* address_change_kills_links: a SetEmail of another address after a link
\* was bound to a ends the link, also when a comes back.
AddressChangeKillsLinks == "addressChangeLink" \notin bad
\* confirm_current_address: a ConfirmEmail(m, a) confirms the address of m's
\* last SetEmail.
ConfirmCurrentAddress == "confirmOtherAddress" \notin bad
\* email_link_matchable: a wall link bound to a signs in only while m holds
\* a and confirmed it since its last SetEmail, or m never signed in.
EmailLinkMatchable == "emailLinkUnmatched" \notin bad
\* confirm_needs_mailbox: a ConfirmEmail(m, a) comes through a link mailed
\* to a.
ConfirmNeedsMailbox == "confirmNotMailed" \notin bad
\* no_session_swap (email part): a browser signed in as m1 with session s0
\* takes no link of another member while s0 is not revoked. s0 is the
\* browser's current session: here an accept in a signed-in browser
\* replaces its cookie, a trace email.spthy does not have.
NoSessionSwap == "sessionSwap" \notin bad
\* confirm_in_signed_in_browser_only_confirms: a browser signed in as m
\* (session not revoked) that opens m's confirm link only confirms. The
\* session is the browser's current one, as for NoSessionSwap.
ConfirmOnlyInSignedIn == "confirmMadeSession" \notin bad

\* code_in_asking_browser: a wall link's code signs in only the browser that
\* asked for the link.
CodeInAskingBrowser == "codeOtherBrowser" \notin bad
\* code_after_restart: a code works only while the server that minted its
\* link runs (the binding is in memory).
CodeEndsAtRestart == "codeAfterRestart" \notin bad

\* The witness: TLC must report it violated once a run meets every tag of
\* Watch in order.
W == seen < Cardinality(Watch)

TypeOK ==
  /\ step \in 0..MaxSteps
  /\ bad \subseteq {"linkTwice", "confirmTwice", "replacedLink",
                    "addressBound", "addressChangeLink", "confirmOtherAddress",
                    "emailLinkUnmatched", "confirmNotMailed", "sessionSwap",
                    "confirmMadeSession", "codeOtherBrowser",
                    "codeAfterRestart"}
=============================================================================
