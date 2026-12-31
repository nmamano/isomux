---------------------------------- MODULE MC ----------------------------------
EXTENDS Update
\* The constants of each model come from its .cfg; check.sh derives one run
\* per property, with the fix flags it names turned off.

\* Witnesses: each is violated when TLC reaches the state it names.
\* An update that lands on the new release.
W_Updated == ~(Ended /\ status = "updated" /\ UpOn("New"))
\* A failed start or readiness check that rolls back to the old release.
W_RolledBack == ~(Ended /\ status = "rolledBack" /\ UpOn("Old"))
\* A failed build that restores the old code with the service untouched.
W_BuildRestored == ~(Ended /\ status = "restoredUntouched" /\ DiskIs("Old"))
\* The already-on-target arm repairs a box an older updater moved.
W_Repaired == ~(Ended /\ status = "repaired" /\ UpOn("New"))
\* A deps sync restores a recorded rule and the office shows the note.
W_FwRestored == ~(UpOn("New") /\ "restored" \in shownNote)
\* install_packages masks caddy on a box whose claim it cannot verify.
W_CaddyMasked == ~cMasked
\* A sync restores from the snapshot file an earlier sync left: the
\* snapshot it holds is not the state Caddy is in (F4).
W_SnapFromFile == ~(pc = "i_mask" /\ iSnap # {} /\
                    (Snap(iSnap).a # cActive \/ Snap(iSnap).e # cEnabled))
\* A retry for the same target keeps the note of a rule an earlier sync
\* restored (F7).
W_NoteKept == ~(pc = "i_out" /\ "restored" \in outcome.kept /\ "restored" \notin iMsgs)
\* A clean run after a kill lands on the new release.
W_LandedAfterKill == ~(Ended /\ runClean /\ kills > 0 /\ Landed /\ UpOn("New"))
\* A clean run after a kill rolls a bad release back.
W_RolledBackAfterKill == ~(Ended /\ runClean /\ kills > 0 /\ Landed /\ status = "rolledBack")
\* A clean run after a stop signal lands.
W_LandedAfterTerm == ~(Ended /\ runClean /\ terms > 0 /\ Landed)
\* A retry (a journal from an earlier run) that fails in the deps phase, or
\* in checkout, install or build, rolls back in full and the office runs.
W_FullRollbackFromDeps == ~(Ended /\ status = "rolledBack" /\ failPhase = "deps" /\ UpOn("Old"))
W_FullRollbackFromBuild == ~(Ended /\ status = "rolledBack" /\ failPhase \in {"checkout", "install", "build"} /\ UpOn("Old"))
\* The repair arm's second start brings the office back.
W_SecondStart == ~(Ended /\ status = "secondStart" /\ Up)
\* The already-on-target check finds the office down and restarts it.
W_NoopRestart == ~(Ended /\ status = "repaired" /\ noop = "down" /\ UpOn("New"))
\* The already-on-target check finds a record that lags and writes it.
W_RecordsCaughtUp == ~(Ended /\ status = "repaired" /\ noop = "lag" /\ UpOn("New")
                       /\ instRel = "New" /\ updater = "New")
\* A failed refresh of the installed updater is a warning: the run lands.
W_RefreshFailed == ~(Ended /\ status = "updated" /\ updater # "New" /\ UpOn("New"))
\* A failed dependency sync says the office is down when it is.
W_DepsDown == ~(Ended /\ status = "depsDown")
\* A rollback puts the copy back, and the old release runs on it.
W_StateRestored == ~(pc = "rb_drop" /\ UpOn("Old"))
\* A run finishes a restore that a cut stopped, and lands.
W_RestoreFinished == ~(pc = "st_state" /\ kills > 0)
\* A run takes an office that answers as the release to go back to.
W_ReleaseAccepted == ~(pc = "settle" /\ inherited)
=============================================================================
