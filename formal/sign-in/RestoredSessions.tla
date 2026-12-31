-------------------------- MODULE RestoredSessions --------------------------
(***************************************************************************)
(* The browser sessions of one member across a removal, a restore and      *)
(* restarts, in memory and in sessions.json. The write of the file can     *)
(* fail, the office can stop before the removal comes to the sessions, and *)
(* a cookie can be used while the member has no record.                    *)
(* Copies: server/auth/sessions.ts, server/auth/state.ts,                  *)
(* server/office-users-routes.ts. See formal/sign-in/README.md.            *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Bugs,     \* guards left out (mutants)
  Ids       \* the sessions of a run

VARIABLES
  rec,      \* the member has a record
  mem, disk,\* their sessions in memory and in sessions.json
  unsaved,  \* the mark of saveEnds: an end is in memory only
  tail,     \* a removal has not come to the sessions yet
  used,     \* ids made so far
  \* Ghost state.
  old,      \* the sessions made before a removal
  refused   \* the last restore was refused

vars == <<rec, mem, disk, unsaved, tail, used, old, refused>>
Has(g) == g \notin Bugs

Init ==
  /\ rec = TRUE /\ mem = {} /\ disk = {} /\ unsaved = FALSE /\ tail = FALSE
  /\ used = {} /\ old = {} /\ refused = FALSE

\* acceptInvite: a failed write rolls back, so only a saved one is a step.
SignIn(id) ==
  /\ rec /\ id \notin used /\ used' = used \cup {id}
  /\ mem' = mem \cup {id} /\ disk' = mem' /\ unsaved' = FALSE
  /\ UNCHANGED <<rec, tail, old, refused>>

\* users.delete, the mutex section of the record.
Remove ==
  /\ rec /\ ~tail /\ rec' = FALSE /\ tail' = TRUE
  /\ old' = old \cup mem \cup disk /\ refused' = FALSE
  /\ UNCHANGED <<mem, disk, unsaved, used>>

\* Then, after a wait, evictSessionsForUserId: the memory whatever the disk
\* does, and no write when there is nothing to end. A restore can come first.
RemoveTail(ok) ==
  /\ tail /\ tail' = FALSE /\ mem' = {}
  /\ IF mem = {} THEN UNCHANGED <<disk, unsaved>>
     ELSE /\ disk' = IF ok THEN {} ELSE disk
          /\ unsaved' = ~ok
  /\ UNCHANGED <<rec, used, old, refused>>

\* validateByHash with no record: the memory only, with no write and no mark.
StaleUse(id) ==
  /\ ~rec /\ id \in mem /\ mem' = mem \ {id}
  /\ UNCHANGED <<rec, disk, unsaved, tail, used, old, refused>>

\* Any other good write of the file: another member's session.
OtherWrite ==
  /\ disk' = mem /\ unsaved' = FALSE
  /\ UNCHANGED <<rec, mem, tail, used, old, refused>>

\* users.restore, endSessionsForRestore: the file is written each time, and a
\* failed write refuses the restore.
RestoreWrites ==
  \/ Has("always") /\ Has("ends")
  \/ Has("ends") /\ (mem # {} \/ unsaved)
Restore(ok) ==
  /\ ~rec
  /\ mem' = IF Has("ends") THEN {} ELSE mem
  /\ IF RestoreWrites
     THEN /\ disk' = IF ok THEN {} ELSE disk
          /\ unsaved' = ~ok
          /\ rec' = (ok \/ ~Has("refuses"))
     ELSE /\ UNCHANGED <<disk, unsaved>> /\ rec' = TRUE
  /\ refused' = ~rec'
  /\ UNCHANGED <<tail, used, old>>

\* A restart: the memory comes from the file, and the rest of a removal is
\* gone.
Restart ==
  /\ mem' = disk /\ unsaved' = FALSE /\ tail' = FALSE
  /\ UNCHANGED <<rec, disk, used, old, refused>>

Next ==
  \/ \E id \in Ids : SignIn(id) \/ StaleUse(id)
  \/ Remove \/ OtherWrite \/ Restart
  \/ \E ok \in BOOLEAN : RemoveTail(ok) \/ Restore(ok)

Spec == Init /\ [][Next]_vars

(* ---------- The claim ---------- *)

\* A session from before a removal signs nobody in after the restore, also
\* after a restart.
OldSessionsDead == rec => mem \cap old = {}

(* ---------- Witnesses: TLC must report each one violated ---------- *)
\* The removal is over, and a restart brought an old session back to memory.
W_BackInMemory == ~(~rec /\ ~tail /\ mem \cap old # {})
\* An old session is in the file alone, with no mark.
W_NoMark == ~(~rec /\ ~tail /\ mem = {} /\ ~unsaved /\ disk \cap old # {})
W_Refused == ~refused
\* The member is back and has a new session.
W_NewSession == ~(rec /\ old # {} /\ mem \ old # {})
\* A restore came before the removal ended the sessions.
W_RestoreFirst == ~(tail /\ rec /\ old # {})
=============================================================================
