------------------------------ MODULE Container ------------------------------
(***************************************************************************)
(* The update of a container install (the container part of update.sh), with *)
(* a failure, a kill or a power loss between any two steps, and the resume. *)
(* The git install is Update.tla; the journal's phases mean the same here.  *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS
    NewGood,            \* the new image answers with its own version
    KeepCopy, SyncWhole, HasGate, HasResume, RecordsFromCopy, KeepOldImage, ResumeFinalizes, SaysFirst,
                        \* what a mutant turns off
    MaxKills, MaxFaults, MaxRuns

VARIABLES
    \* The files that publish replaces, the records (release, revision, image)
    \* and docker's images. dirty: written since the last sync.
    files, records, oldImage, newImage, dirty,
    \* The copy of the old files and records; the journal's phase; the resume
    \* and the gate are installed.
    copy, phase, armed,
    \* The office: "off", or the release it runs, and if it answers.
    office, answers, startJob,
    pc, by, kills, faults, runs, prev, status

disk == <<files, records, oldImage, newImage, dirty>>
jour == <<copy, phase, armed>>
off == <<office, answers>>
bud == <<kills, faults, runs>>
vars == <<disk, jour, off, startJob, pc, by, bud, prev, status>>

Init ==
    /\ files = "Old" /\ records = "Old" /\ oldImage = TRUE /\ newImage = FALSE /\ dirty = {}
    /\ copy = FALSE /\ phase = "none" /\ armed = FALSE
    /\ office = "Old" /\ answers = TRUE /\ startJob = FALSE
    /\ pc = "idle" /\ by = "none" /\ kills = 0 /\ faults = 0 /\ runs = 0 /\ prev = "none" /\ status = "none"

Closed == HasGate /\ armed /\ phase \in {"mixed", "back"}
Pending == HasResume /\ armed /\ phase # "none"
ImageOf(f) == (f = "Old" /\ oldImage) \/ (f = "New" /\ newImage)
\* docker compose up with the files on the disk.
StartOffice ==
    IF Closed THEN UNCHANGED off
    ELSE /\ office' = files
         /\ answers' = (ImageOf(files) /\ (files = "Old" \/ NewGood))
StopOffice == office' = "off" /\ answers' = FALSE
Sync == dirty' = {}
End(s) == pc' = "idle" /\ status' = s

\* container_prepare: the pull, the copy (synced), the journal and the resume.
\* A run can take over from a journal that says the old release is whole. Its
\* copy goes while that journal stands.
Prepare ==
    \/ /\ pc = "idle" /\ runs < MaxRuns /\ ~startJob /\ phase \in {"none", "deps", "restored"} /\ files = "Old"
       /\ runs' = runs + 1 /\ pc' = "pull" /\ by' = "run" /\ status' = "running"
       /\ UNCHANGED <<disk, jour, off, startJob, kills, faults, prev>>
    \/ /\ pc = "pull" /\ newImage' = TRUE /\ dirty' = dirty \cup {"image"} /\ pc' = "drop_old"
       /\ UNCHANGED <<files, records, oldImage, jour, off, startJob, by, bud, prev, status>>
    \/ /\ pc = "drop_old" /\ copy' = FALSE /\ pc' = "keep"
       /\ UNCHANGED <<disk, phase, armed, off, startJob, by, bud, prev, status>>
    \/ /\ pc = "keep" /\ copy' = KeepCopy /\ Sync /\ pc' = "j_deps"
       /\ UNCHANGED <<files, records, oldImage, newImage, phase, armed, off, startJob, by, bud, prev, status>>
    \/ /\ pc = "j_deps" /\ phase' = "deps" /\ armed' = TRUE /\ pc' = "stop"
       /\ UNCHANGED <<disk, copy, off, startJob, by, bud, prev, status>>

\* container_state: the new files, then a sync, then "whole".
Publish ==
    \/ /\ pc = "stop" /\ StopOffice /\ pc' = "j_mixed"
       /\ UNCHANGED <<disk, jour, startJob, by, bud, prev, status>>
    \/ /\ pc = "j_mixed" /\ phase' = "mixed" /\ pc' = "pub1"
       /\ UNCHANGED <<disk, copy, armed, off, startJob, by, bud, prev, status>>
    \/ /\ pc \in {"pub1", "pub2"}
       /\ files' = (IF pc = "pub1" THEN "Mixed" ELSE "New") /\ dirty' = dirty \cup {"files"}
       /\ pc' = (IF pc = "pub1" THEN "pub2" ELSE "whole") /\ oldImage' = (oldImage /\ KeepOldImage)
       /\ UNCHANGED <<records, newImage, jour, off, startJob, by, bud, prev, status>>
    \/ /\ pc = "whole" /\ (IF SyncWhole THEN Sync ELSE UNCHANGED dirty) /\ phase' = "whole" /\ pc' = "start"
       /\ UNCHANGED <<files, records, oldImage, newImage, copy, armed, off, startJob, by, bud, prev, status>>

Ready ==
    \/ /\ pc = "start" /\ StartOffice /\ pc' = "ready"
       /\ UNCHANGED <<disk, jour, startJob, by, bud, prev, status>>
    \/ /\ pc = "ready" /\ pc' = (IF answers /\ office = "New" THEN "landed" ELSE "rb_back")
       /\ UNCHANGED <<disk, jour, off, startJob, by, bud, prev, status>>
    \/ /\ pc = "landed" /\ phase' = "landed" /\ pc' = "fin_prev"
       /\ UNCHANGED <<disk, copy, armed, off, startJob, by, bud, prev, status>>

\* container_finalize: the old release for isomux-rescue rollback, the records
\* (one rename each), the old image, the final status, a sync, and
\* settle_update.
Finalize ==
    \/ /\ pc = "fin_prev" /\ pc' = "fin_rec1"
       /\ LET from == IF RecordsFromCopy /\ copy THEN "Old" ELSE records
          IN prev' = IF from = "Old" THEN "Old" ELSE prev
       /\ dirty' = dirty \cup {"prev"}
       /\ UNCHANGED <<files, records, oldImage, newImage, jour, off, startJob, by, bud, status>>
    \/ /\ pc \in {"fin_rec1", "fin_rec2"}
       /\ records' = (IF pc = "fin_rec1" /\ records = "Old" THEN "Mixed" ELSE "New")
       /\ dirty' = dirty \cup {"records"} /\ pc' = (IF pc = "fin_rec1" THEN "fin_rec2" ELSE "fin_image")
       /\ UNCHANGED <<files, oldImage, newImage, jour, off, startJob, by, bud, prev, status>>
    \/ /\ pc = "fin_image" /\ oldImage' = FALSE /\ pc' = "fin_status"
       /\ UNCHANGED <<files, records, newImage, dirty, jour, off, startJob, by, bud, prev, status>>
    \/ /\ pc = "fin_status" /\ status' = (IF SaysFirst THEN "updated" ELSE status) /\ Sync /\ pc' = "settle"
       /\ UNCHANGED <<files, records, oldImage, newImage, jour, off, startJob, by, bud, prev>>

\* container_roll_back and the resume's way back.
WayBack ==
    \/ /\ pc = "rb_back" /\ phase' = "back" /\ pc' = "rb_stop"
       /\ UNCHANGED <<disk, copy, armed, off, startJob, by, bud, prev, status>>
    \/ /\ pc = "rb_stop" /\ StopOffice /\ pc' = "rb_files1"
       /\ UNCHANGED <<disk, jour, startJob, by, bud, prev, status>>
    \/ /\ pc \in {"rb_files1", "rb_files2"}
       /\ IF ~copy THEN UNCHANGED <<files, records>>
          ELSE /\ files' = (IF pc = "rb_files1" /\ files # "Old" THEN "Mixed" ELSE "Old")
               /\ records' = "Old"
       /\ dirty' = dirty \cup {"files"} /\ pc' = (IF pc = "rb_files1" THEN "rb_files2" ELSE "rb_restored")
       /\ UNCHANGED <<oldImage, newImage, jour, off, startJob, by, bud, prev, status>>
    \/ /\ pc = "rb_restored" /\ Sync /\ phase' = "restored" /\ pc' = "rb_start"
       /\ UNCHANGED <<files, records, oldImage, newImage, copy, armed, off, startJob, by, bud, prev, status>>
    \/ /\ pc = "rb_start" /\ (IF answers THEN UNCHANGED off ELSE StartOffice) /\ pc' = "rb_ready"
       /\ UNCHANGED <<disk, jour, startJob, by, bud, prev, status>>
    \/ /\ pc = "rb_ready"
       /\ (IF answers THEN pc' = "settle" /\ UNCHANGED status ELSE End("recoveryFailed"))
       /\ UNCHANGED <<disk, jour, off, startJob, by, bud, prev>>

\* settle_update: the journal goes first, then the copy.
Settle ==
    \/ /\ pc = "settle" /\ phase' = "none" /\ pc' = "drop"
       /\ UNCHANGED <<disk, copy, armed, off, startJob, by, bud, prev, status>>
    \/ /\ pc = "drop" /\ copy' = FALSE /\ End(IF files = "New" THEN "updated" ELSE "back")
       /\ UNCHANGED <<disk, phase, armed, off, startJob, by, bud, prev>>

\* container_resume, up to READY=1, and then by phase.
Resume ==
    \/ /\ pc = "idle" /\ Pending /\ pc' = "rs" /\ by' = "resume" /\ status' = "running"
       /\ UNCHANGED <<disk, jour, off, startJob, bud, prev>>
    \/ /\ pc = "rs" /\ startJob' = FALSE
       /\ phase' = (IF phase = "mixed" THEN "back" ELSE phase)
       /\ pc' = (CASE phase \in {"mixed", "back"} -> "rb_stop"
                   [] phase \in {"deps", "restored"} -> "rb_start"
                   [] phase = "whole" -> "ready"
                   [] phase = "landed" -> IF ResumeFinalizes THEN "fin_prev" ELSE "fin_status")
       /\ (IF phase \in {"whole", "landed", "deps", "restored"} /\ ~answers THEN StartOffice ELSE UNCHANGED off)
       /\ UNCHANGED <<disk, copy, armed, by, bud, prev, status>>

\* A step fails (a full disk, docker). Before its own journal a run changed
\* nothing, and after "landed" the resume writes the records.
Fault ==
    /\ faults < MaxFaults /\ pc \in {"pull", "drop_old", "keep", "j_deps", "fin_rec1", "fin_rec2", "stop", "j_mixed", "pub1", "pub2", "whole", "start", "ready",
                                      "rb_stop", "rb_files1", "rb_files2", "rb_restored", "rb_start", "rb_ready"}
    /\ faults' = faults + 1
    /\ IF pc \in {"pull", "drop_old", "keep", "j_deps"} THEN End("notChanged")
       ELSE IF pc \in {"fin_rec1", "fin_rec2"} THEN End("recordsFailed")
       ELSE IF pc \in {"rb_stop", "rb_files1", "rb_files2", "rb_restored", "rb_start", "rb_ready"} THEN End("recoveryFailed")
       ELSE pc' = (IF phase = "deps" THEN "rb_start" ELSE "rb_back") /\ UNCHANGED status
    /\ UNCHANGED <<disk, jour, off, startJob, by, kills, runs, prev>>

\* A kill of the updater, or a power loss: what nothing synced is torn or, for
\* the records (a rename each), old again.
Kill ==
    /\ pc # "idle" /\ kills < MaxKills /\ kills' = kills + 1 /\ pc' = "idle"
    /\ status' = (IF status = "running" THEN "killed" ELSE status)
    /\ \/ /\ startJob' = FALSE /\ UNCHANGED <<disk, armed, prev>>
          /\ (IF startJob THEN StartOffice ELSE UNCHANGED off)
       \/ /\ StopOffice /\ startJob' = TRUE /\ Sync
          /\ files' \in (IF "files" \in dirty THEN {files, "Mixed"} ELSE {files})
          /\ newImage' \in (IF "image" \in dirty THEN {newImage, FALSE} ELSE {newImage})
          /\ records' \in (IF "records" \in dirty THEN {records, "Mixed", "Old"} ELSE {records})
          /\ prev' \in (IF "prev" \in dirty THEN {prev, "none"} ELSE {prev})
          /\ UNCHANGED <<oldImage, armed>>
    /\ UNCHANGED <<copy, phase, by, faults, runs>>

BootStart ==
    /\ pc = "idle" /\ startJob /\ ~Pending /\ startJob' = FALSE /\ StartOffice
    /\ UNCHANGED <<disk, jour, pc, by, bud, prev, status>>

Rest == pc = "idle" /\ UNCHANGED vars

Next == Prepare \/ Publish \/ Ready \/ Finalize \/ WayBack \/ Settle \/ Resume \/ Fault \/ Kill \/ BootStart \/ Rest
Spec == Init /\ [][Next]_vars

Settled == pc = "idle" /\ ~startJob /\ ~Pending
\* No person had to do anything: the office runs one whole release, answers,
\* and the records name it, so that the next update can start.
OfficeUp == Settled => (office \in {"Old", "New"} /\ answers)
OneRelease == Settled => (files \in {"Old", "New"} /\ office = files /\ records = files)
\* The office never starts on the files of two releases.
StartsWhole == office # "Mixed"
\* The way back needs the old image until the update landed.
OldImageStays == phase \in {"deps", "mixed", "whole", "back", "restored"} => oldImage
\* isomux-rescue rollback finds the release that the update replaced.
PreviousKnown == (Settled /\ status = "updated") => prev = "Old"
\* With the journal gone, no resume corrects the status, and the office reads
\* "running" with no updater as a failure.
LandedIsSaid == (pc = "drop" /\ files = "New") => status = "updated"
W_Updated == ~(Settled /\ status = "updated" /\ kills > 0)
W_TakenBack == ~(Settled /\ status = "back" /\ by = "resume")
=============================================================================
