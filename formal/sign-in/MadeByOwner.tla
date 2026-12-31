---------------------------- MODULE MadeByOwner ----------------------------
(***************************************************************************)
(* What one office owner (O) made before they lost the right to it: links  *)
(* that sign in as somebody else, and the open office move (its code, or   *)
(* the new office that paired with it; a copy of the office is the same    *)
(* state with the same checks). Three events end them: the member          *)
(* removal, the demotion, and the emergency sign-out of the admin socket.  *)
(* P is another owner, "socket" the admin socket.                          *)
(* Copies: server/auth/invites.ts, server/auth/refusal.ts,                 *)
(* server/office-move.ts, server/office-move-wiring.ts,                    *)
(* server/office-users-routes.ts, server/office-sign-out.ts.               *)
(* See formal/sign-in/README.md.                                           *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Events,   \* subset of {"remove", "demote", "revoke"}
  Parts,    \* subset of {"links", "move"}
  Bugs,     \* guards left out (mutants); dropAll: an event drops every link
  Ids       \* the links of a run

VARIABLES
  role,     \* O's record: "owner", "member" or "gone"
  sess,     \* O has a live session
  mem, disk,\* link rows <<id, maker>> in memory and in invites.json
  move,     \* the move state file: "none", "code" or "paired" (O began it)
  used,     \* ids minted so far
  pend,     \* requests of O authorized and not finished: subset of
            \* {"link", "code"}
  dead,     \* of these, the ones whose own session ended (a new sign-in is
            \* another session)
  tail,     \* a removal has not come to the sessions and the links yet
  \* Ghost state.
  latePend, \* of pend, the requests authorized before an event
  cutL,     \* links that an event ended
  cutM,     \* an event ended the open move
  bad,      \* what opened after an event ended it: "link", "move"
  \* Ghost state of the witnesses only.
  ended,    \* an event ran
  fresh,    \* of pend, the requests authorized after an event
  newL,     \* links minted from such a request
  newM      \* the open move was minted from such a request

new == <<ended, fresh, newL, newM>>
vars == <<role, sess, mem, disk, move, used, pend, dead, tail, latePend, cutL, cutM, bad, new>>
Has(g) == g \notin Bugs
Owner == role = "owner"

Init ==
  /\ role = "owner" /\ sess = TRUE /\ mem = {} /\ disk = {} /\ move = "none"
  /\ used = {} /\ pend = {} /\ dead = {} /\ latePend = {} /\ cutL = {} /\ cutM = FALSE
  /\ bad = {} /\ tail = FALSE
  /\ ended = FALSE /\ fresh = {} /\ newL = {} /\ newM = FALSE

OfO(rows) == {r \in rows : r[2] = "O"}

(* ---------- Requests: authorized, then the write ---------- *)

Ask(w) ==
  /\ Owner /\ sess /\ w \notin pend
  /\ (w = "link" => "links" \in Parts) /\ (w = "code" => "move" \in Parts)
  /\ pend' = pend \cup {w}
  /\ fresh' = IF ended THEN fresh \cup {w} ELSE fresh
  /\ UNCHANGED <<role, sess, mem, disk, move, used, dead, tail, latePend, cutL, cutM, bad, ended, newL, newM>>

Done(w) ==
  /\ pend' = pend \ {w} /\ dead' = dead \ {w} /\ latePend' = latePend \ {w}
  /\ fresh' = fresh \ {w}

\* mintInvite, in its mutex section: the caller's session is live, and the
\* maker of a link for somebody else is an owner.
MintLink(id) ==
  /\ "link" \in pend /\ id \notin used
  /\ Has("mintSession") => "link" \notin dead
  /\ Has("mintRole") => Owner
  /\ mem' = mem \cup {<<id, "O">>} /\ disk' = mem'
  /\ used' = used \cup {id} /\ Done("link")
  /\ cutL' = IF "link" \in latePend THEN cutL \cup {id} ELSE cutL
  /\ newL' = IF "link" \in fresh THEN newL \cup {id} ELSE newL
  /\ UNCHANGED <<role, sess, move, tail, cutM, bad, ended, newM>>

\* office.mintMoveCode: authorized again directly before the write.
MintCode ==
  /\ "code" \in pend /\ move \in {"none", "code"}
  /\ Has("codeAgain") => (Owner /\ "code" \notin dead)
  /\ move' = "code" /\ Done("code")
  /\ cutM' = ("code" \in latePend)
  /\ newM' = ("code" \in fresh)
  /\ UNCHANGED <<role, sess, mem, disk, used, tail, cutL, bad, ended, newL>>

Refuse(w) ==
  /\ w \in pend /\ Done(w)
  /\ UNCHANGED <<role, sess, mem, disk, move, used, tail, cutL, cutM, bad, ended, newL, newM>>

MintOther(id, who) ==
  /\ "links" \in Parts /\ id \notin used
  /\ mem' = mem \cup {<<id, who>>} /\ disk' = mem' /\ used' = used \cup {id}
  /\ UNCHANGED <<role, sess, move, pend, dead, tail, latePend, cutL, cutM, bad, new>>

(* ---------- The three events ---------- *)

\* The ghost state after an event: what O made is ended. linksSaid, moveSaid:
\* the event did not report that this part failed.
Cut(linksSaid, moveSaid) ==
  /\ cutL' = IF linksSaid THEN cutL \cup {r[1] : r \in OfO(mem)} ELSE cutL
  /\ cutM' = (cutM \/ (moveSaid /\ move # "none"))
  /\ latePend' = pend
  /\ ended' = TRUE /\ fresh' = {} /\ UNCHANGED <<newL, newM>>

DropO == IF "dropAll" \in Bugs THEN {}
         ELSE IF Has("dropLinks") THEN mem \ OfO(mem) ELSE mem
EndMove(ok) == IF Has("endMove") /\ ok THEN "none" ELSE move

\* POST /admin/revoke (revokeSignIns, signOutEnds.endMove), in one mutex
\* section: a failed write puts the rows back and is reported.
Revoke(okL, okM) ==
  /\ "revoke" \in Events /\ role # "gone"
  /\ sess' = FALSE /\ dead' = pend
  /\ mem' = IF okL THEN DropO ELSE mem
  /\ disk' = IF okL THEN DropO ELSE disk
  /\ move' = EndMove(okM)
  /\ Cut(okL \/ ~Has("report"), okM \/ ~Has("report"))
  /\ UNCHANGED <<role, used, pend, tail, bad>>

\* writeMemberChange, endOwnerWork: the role first; the links go from the
\* memory whatever the disk does, and a failure is only logged.
Demote(okL, okM) ==
  /\ "demote" \in Events /\ Owner
  /\ role' = "member"
  /\ mem' = DropO
  /\ disk' = IF okL THEN DropO ELSE disk
  /\ move' = EndMove(okM)
  /\ Cut(TRUE, TRUE)
  /\ UNCHANGED <<sess, used, pend, dead, tail, bad>>

\* users.delete, the mutex section of the record: the move ends with it, and
\* a failure keeps the member.
Remove(okM) ==
  /\ "remove" \in Events /\ role # "gone"
  /\ Has("removeThrows") => (okM \/ move = "none" \/ ~Has("endMove"))
  /\ role' = "gone" /\ tail' = TRUE
  /\ move' = EndMove(okM)
  /\ Cut(TRUE, TRUE)
  /\ UNCHANGED <<sess, mem, disk, used, pend, dead, bad>>

\* Then, each after a wait, the sessions (evictSessionsForUserId) and the links
\* (revokeInvitesForUser: a failed write puts the rows back). A restore can come
\* before it.
RemoveTail(okL) ==
  /\ tail /\ tail' = FALSE
  /\ sess' = FALSE /\ dead' = pend
  /\ mem' = IF okL THEN DropO ELSE mem
  /\ disk' = IF okL THEN DropO ELSE disk
  /\ UNCHANGED <<role, move, used, pend, latePend, cutL, cutM, bad, new>>

(* ---------- The ways back ---------- *)

\* With the role back, a request whose session is live is an owner's.
BackToOwner == latePend' = latePend \cap dead

\* A change to owner: both ends come first (endOwnerWork), and a failure stops
\* it.
Promote ==
  /\ role = "member"
  /\ role' = "owner"
  /\ IF Has("promoteEnds")
     THEN mem' = mem \ OfO(mem) /\ disk' = mem' /\ move' = "none"
     ELSE UNCHANGED <<mem, disk, move>>
  /\ BackToOwner
  /\ UNCHANGED <<sess, used, pend, dead, tail, cutL, cutM, bad, new>>

\* users.restore: the links go again first (a failed write stops it).
Restore ==
  /\ role = "gone" /\ role' = "owner"
  /\ IF Has("restoreDrops") THEN mem' = mem \ OfO(mem) /\ disk' = mem'
     ELSE UNCHANGED <<mem, disk>>
  /\ BackToOwner
  /\ UNCHANGED <<sess, move, used, pend, dead, tail, cutL, cutM, bad, new>>

SignIn ==
  /\ role # "gone" /\ ~sess /\ sess' = TRUE
  /\ UNCHANGED <<role, mem, disk, move, used, pend, dead, tail, latePend, cutL, cutM, bad, new>>

\* A restart: the memory comes from the file, and the requests are gone, with
\* the rest of a removal.
Restart ==
  /\ mem' = disk /\ pend' = {} /\ dead' = {} /\ latePend' = {} /\ tail' = FALSE
  /\ fresh' = {}
  /\ UNCHANGED <<role, sess, disk, move, used, cutL, cutM, bad, ended, newL, newM>>

\* extendInvite by P: the link becomes theirs. Not one whose maker is no owner.
Extend(r) ==
  /\ r \in mem /\ r[2] = "O"
  /\ Has("extendMaker") => Owner
  /\ mem' = (mem \ {r}) \cup {<<r[1], "P">>} /\ disk' = mem'
  /\ UNCHANGED <<role, sess, move, used, pend, dead, tail, latePend, cutL, cutM, bad, new>>

(* ---------- The uses ---------- *)

\* acceptInvite, letsLink: a link for somebody else needs a maker who is an
\* owner.
Accept(r) ==
  /\ r \in mem
  /\ (r[2] = "O" /\ Has("makerRule")) => Owner
  /\ mem' = mem \ {r} /\ disk' = mem'
  /\ bad' = bad \cup (IF r[1] \in cutL THEN {"link"} ELSE {})
  /\ UNCHANGED <<role, sess, move, used, pend, dead, tail, latePend, cutL, cutM, new>>

\* The redeem of the code (redeemMoveCode), or a request of the paired new
\* office (sessionOf).
UseMove ==
  /\ move # "none"
  /\ Has("moveRule") => Owner
  /\ move' = "paired"
  /\ bad' = bad \cup (IF cutM THEN {"move"} ELSE {})
  /\ UNCHANGED <<role, sess, mem, disk, used, pend, dead, tail, latePend, cutL, cutM, new>>

\* An owner's cancel, the end of a copy (markCopyDone), or the time ran out.
CancelMove ==
  /\ move # "none" /\ move' = "none" /\ cutM' = FALSE
  /\ UNCHANGED <<role, sess, mem, disk, used, pend, dead, tail, latePend, cutL, bad, new>>

Next ==
  \/ \E w \in {"link", "code"} : Ask(w) \/ Refuse(w)
  \/ \E id \in Ids : MintLink(id) \/ \E who \in {"P", "socket"} : MintOther(id, who)
  \/ MintCode
  \/ \E okL, okM \in BOOLEAN : Revoke(okL, okM) \/ Demote(okL, okM)
  \/ \E ok \in BOOLEAN : Remove(ok) \/ RemoveTail(ok)
  \/ Promote \/ Restore \/ SignIn \/ Restart
  \/ \E r \in mem : Extend(r) \/ Accept(r)
  \/ UseMove \/ CancelMove

Spec == Init /\ [][Next]_vars

(* ---------- The claims ---------- *)

\* What O made before an event opens nothing after it, unless the event said
\* that this part failed.
LinksEnded == "link" \notin bad
MoveEnded == "move" \notin bad
\* No event takes a link that another owner or the socket made.
OthersStay ==
  [][(role' # role \/ sess' # sess \/ tail' # tail) =>
       {r \in mem : r[2] # "O"} \subseteq mem']_vars

(* ---------- Witnesses: TLC must report each one violated ---------- *)
\* The removal is over, and a link of P, or of O (its write failed), is there.
W_OtherAfterEvent == ~(role = "gone" /\ ~tail /\ \E r \in mem : r[2] = "P")
W_StaleRow == ~(role = "gone" /\ ~tail /\ OfO(mem) # {})
\* A new link or move of O, asked for after an event, works again.
W_NewLinkAfterReturn == ~(Owner /\ \E r \in mem : r[2] = "O" /\ r[1] \in newL)
W_NewMoveAfterReturn == ~(Owner /\ newM /\ move = "paired")
\* A restore came before the sessions and the links of the removal ended.
W_RestoreBeforeTail == ~(tail /\ Owner)
\* The end of the move was not saved at a demotion.
W_StaleMove == ~(role = "member" /\ move = "paired")
=============================================================================
