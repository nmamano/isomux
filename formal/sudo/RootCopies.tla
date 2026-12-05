----------------------------- MODULE RootCopies -----------------------------
(***************************************************************************)
(* Root copies (formal/sudo/README.md): Isomux Main's procedure that puts  *)
(* main's version of isomux-member-user, isomux-member-runner@.service and *)
(* isomux-rescue in place through one sudo request (the isomux-main skill, *)
(* "Root copies").                                                         *)
(*                                                                         *)
(* Main writes each file into /tmp/isomux-root-files/ with git show, takes *)
(* a sha256, and opens a sudo request whose command does, per file, joined *)
(* with &&:                                                                *)
(*     T=$(mktemp) && cp /tmp/isomux-root-files/<f> "$T"                   *)
(*       && echo "<hash> $T" | sha256sum -c                                *)
(*       && install -m <mode> "$T" <dest> && rm -f "$T"                    *)
(* The staging folder is writable by the office's account, so any agent    *)
(* can rewrite a staged file at any time: the attacker of this model.      *)
(* The member approves the hashes the card shows; nobody can tell a hash   *)
(* from another, so the model lets the member approve any card.            *)
(*                                                                         *)
(* GNU install writes the destination in place (coreutils 9.4: same inode, *)
(* truncated, then filled): killed during the copy, it leaves a partial    *)
(* file. A stop of the office kills the root command (the sudo model).     *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    Files,          \* the root copies, in the command's order (a sequence)
    HashFrom,       \* "staged": Main hashes the file it staged;
                    \* "git": Main hashes git show's output itself
    AtomicInstall,  \* TRUE: install into a sibling, then mv -f (the fix)
    MaxSwap,        \* attacker writes in a run
    MaxStop,        \* stops in a run
    Bugs,           \* defects put back (README "Teeth")
    KnownGaps       \* gaps the board tracks; a property excuses only these

N == Len(Files)
Idx == 1..N

\* What a file can hold: the version before the request, main's version,
\* the attacker's bytes, a partial write.
Contents == {"old", "main", "evil", "part"}
None == "none"

VARIABLES
    staged,   \* [Idx -> {None, "main", "evil"}]: the staging folder
    hash,     \* [Idx -> {None, "main", "evil"}]: the hash in the command
    tmp,      \* [Idx -> {None, "main", "evil"}]: root's mktemp copy
    dest,     \* [Idx -> Contents]: the installed copy
    pc,       \* "stage", "hash", "asked", "run", "done", "failed", "dead"
    i,        \* the file the run is at
    step,     \* "cp", "check", "install", "write", "rm"
    swaps, stops

vars == <<staged, hash, tmp, dest, pc, i, step, swaps, stops>>

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps

Init ==
    /\ staged = [k \in Idx |-> None]
    /\ hash = [k \in Idx |-> None]
    /\ tmp = [k \in Idx |-> None]
    /\ dest = [k \in Idx |-> "old"]
    /\ pc = "stage"
    /\ i = 1
    /\ step = "cp"
    /\ swaps = 0 /\ stops = 0

-----------------------------------------------------------------------------
(* Isomux Main *)

\* git show <sha>:<path> > /tmp/isomux-root-files/<f>, for every file.
Stage ==
    /\ pc = "stage"
    /\ staged' = [k \in Idx |-> "main"]
    /\ pc' = "hash"
    /\ UNCHANGED <<hash, tmp, dest, i, step, swaps, stops>>

\* Main takes each sha256 and opens the sudo request with them.
Hash ==
    /\ pc = "hash"
    /\ hash' = IF HashFrom = "git" THEN [k \in Idx |-> "main"] ELSE staged
    /\ pc' = "asked"
    /\ UNCHANGED <<staged, tmp, dest, i, step, swaps, stops>>

\* The member reads the card and runs it (any hashes: a hash says nothing
\* to a person).
Approve ==
    /\ pc = "asked"
    /\ pc' = "run"
    /\ UNCHANGED <<staged, hash, tmp, dest, i, step, swaps, stops>>

-----------------------------------------------------------------------------
(* The attacker: any agent of the office's account *)

Swap(k) ==
    /\ swaps < MaxSwap
    /\ pc \notin {"done", "failed", "dead"}
    /\ staged[k] # "evil"
    /\ staged' = [staged EXCEPT ![k] = "evil"]
    /\ swaps' = swaps + 1
    /\ UNCHANGED <<hash, tmp, dest, pc, i, step, stops>>

-----------------------------------------------------------------------------
(* Root runs the command *)

\* The file the check and the install read: root's private copy, or (bugs)
\* the staged file again.
CheckSrc(k) == IF Bug("checkStaged") THEN staged[k] ELSE tmp[k]
InstallSrc(k) ==
    IF Bug("checkStaged") \/ Bug("installStaged") THEN staged[k] ELSE tmp[k]

Next1(k) == IF k = N THEN [pc |-> "done", i |-> k] ELSE [pc |-> "run", i |-> k + 1]

\* cp /tmp/isomux-root-files/<f> "$T"
Copy ==
    /\ pc = "run" /\ step = "cp"
    /\ tmp' = [tmp EXCEPT ![i] = staged[i]]
    /\ step' = "check"
    /\ UNCHANGED <<staged, hash, dest, pc, i, swaps, stops>>

\* echo "<hash> $T" | sha256sum -c: a mismatch ends the command (&&).
Check ==
    /\ pc = "run" /\ step = "check"
    \* Bug "hashAtRun": the command hashes the staged file when it runs,
    \* instead of naming the hash Main took.
    /\ IF CheckSrc(i) = (IF Bug("hashAtRun") THEN staged[i] ELSE hash[i])
       THEN /\ step' = "install" /\ UNCHANGED pc
       ELSE /\ pc' = "failed" /\ UNCHANGED step
    /\ UNCHANGED <<staged, hash, tmp, dest, i, swaps, stops>>

\* install -m <mode> "$T" <dest>: it opens the destination, truncates it
\* and writes. With the fix, the partial write goes to a sibling and the
\* rename puts the whole file in place at once.
Install ==
    /\ pc = "run" /\ step = "install"
    /\ dest' = IF AtomicInstall THEN dest ELSE [dest EXCEPT ![i] = "part"]
    /\ step' = "write"
    /\ UNCHANGED <<staged, hash, tmp, pc, i, swaps, stops>>

Write ==
    /\ pc = "run" /\ step = "write"
    /\ dest' = [dest EXCEPT ![i] = InstallSrc(i)]
    /\ step' = "rm"
    /\ UNCHANGED <<staged, hash, tmp, pc, i, swaps, stops>>

\* rm -f "$T", then the next file (or the end).
Remove ==
    /\ pc = "run" /\ step = "rm"
    /\ tmp' = [tmp EXCEPT ![i] = None]
    /\ pc' = Next1(i).pc
    /\ i' = Next1(i).i
    /\ step' = "cp"
    /\ UNCHANGED <<staged, hash, dest, swaps, stops>>

\* The office stops during the run: the root command dies where it is.
Stop ==
    /\ pc = "run"
    /\ stops < MaxStop
    /\ pc' = "dead"
    /\ stops' = stops + 1
    /\ UNCHANGED <<staged, hash, tmp, dest, i, step, swaps>>

Next ==
    \/ Stage \/ Hash \/ Approve
    \/ \E k \in Idx : Swap(k)
    \/ Copy \/ Check \/ Install \/ Write \/ Remove
    \/ Stop

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Properties *)

TypeOK ==
    /\ \A k \in Idx : staged[k] \in {None, "main", "evil"}
    /\ \A k \in Idx : hash[k] \in {None, "main", "evil"}
    /\ \A k \in Idx : tmp[k] \in {None, "main", "evil"}
    /\ \A k \in Idx : dest[k] \in Contents
    /\ pc \in {"stage", "hash", "asked", "run", "done", "failed", "dead"}
    /\ step \in {"cp", "check", "install", "write", "rm"}

Whole(k) == dest[k] \in {"old", "main", "evil"}

\* Root installs only the bytes whose hash the approved card shows.
InstalledHashShown ==
    \A k \in Idx : Whole(k) /\ dest[k] # "old" => dest[k] = hash[k]

\* Root installs only main's version: never bytes an agent wrote.
InstalledIsMain ==
    Gap("stagedHash") \/ \A k \in Idx : dest[k] # "evil"

\* When the command ends, or dies with a stop, every copy is whole.
NoHalfCopy ==
    Gap("halfCopy") \/ (pc \in {"done", "failed", "dead"} =>
                           \A k \in Idx : dest[k] # "part")

-----------------------------------------------------------------------------
(* Witnesses: each must be violated (check.sh), so its step is reachable. *)

W_Installed == ~(pc = "done" /\ \A k \in Idx : dest[k] = "main")
W_SwapCaught == ~(pc = "failed" /\ swaps > 0)
W_StopMidway == ~(pc = "dead" /\ dest[1] = "main")
=============================================================================
