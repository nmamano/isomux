------------------------------- MODULE Update -------------------------------
(***************************************************************************)
(* The self-hosted update of a git, system-kind install                    *)
(* (formal/update/README.md): scripts/update.sh and the target release's   *)
(* deploy/install.sh in ISOMUX_DEPS_ONLY mode, with a failure, a kill, a    *)
(* stop signal or a reboot between any two steps, and the retries after.   *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

\* BEGIN CONFORMANCE
\* scripts/update.sh main and git_prepare: the phases of an update that moves
\* the checkout, in order (enter_phase / phase calls).
PHASES == <<"validate", "fetch", "deps", "checkout", "install", "build", "stop", "start", "readiness", "finalize">>
\* git_prepare's already-on-target arm: its phases, in order.
REPAIR_PHASES == <<"deps", "restart", "readiness", "finalize">>
\* update.sh on_error: the phases whose failure runs a recovery, and the
\* recovery it runs. Every other phase (validate, fetch, finalize) is a
\* plain die.
ON_ERROR_ARMS == {<<"deps", "fail_deps">>, <<"checkout", "fail_build">>, <<"install", "fail_build">>, <<"build", "fail_build">>, <<"stop", "fail_ready">>, <<"start", "fail_ready">>, <<"readiness", "fail_ready">>}
\* update.sh git_finalize, in order: the record writes, the Bun prune, the
\* installed-updater refresh and the journal. deps-synced is the last record.
FINALIZE_ORDER == <<"record_previous_release", "record_installed_release", "prune_bun", "refresh_installed_updater", "record_deps_synced", "clear_update_journal", "drop_small_state", "prune_replaced_state">>
\* update.sh repair_finalize, in order: the already-on-target arm's
\* finalize, after its restart or for a record that lags.
REPAIR_FINALIZE_ORDER == <<"record_installed_release", "refresh_installed_updater", "record_deps_synced">>
\* update.sh repair_error: the phases whose failure does more than die, and
\* what it does (on_error's deps arm; one more stop and svc start). Every
\* other arm (readiness, finalize, *) is a plain die.
REPAIR_ERROR_ARMS == {<<"deps", "on_error">>, <<"restart", "svc start">>}
\* Each repair_error arm runs this first: the provisional tag goes back.
REPAIR_ERROR_RESTORES == "restore_repair_tag"
\* main runs `trap - ERR` after `phase finalize`: finalize has no ERR trap,
\* so every finalize step is guarded (a warning).
ERR_TRAP_OFF_PHASE == "finalize"
\* deploy/install.sh deps_only: the steps the model holds, in order.
DEPS_ONLY_ORDER == <<"snapshot_caddy_state", "install_packages", "restore_caddy_state", "backfill_firewall_record", "restore_recorded_firewall_rules", "install_browser", "write_update_outcome">>
\* deploy/install.sh WEB_HTTP_RULE and WEB_HTTPS_RULE, and the first lines
\* restore_recorded_firewall_rules accepts in FIREWALL_PORTS_FILE.
WEB_RULES == {"80/tcp", "443/tcp"}
FIREWALL_RECORD_KINDS == {"kind=install", "kind=backfill"}
\* The trap facts the environment rests on.
\* update.sh: the signals main traps (to on_signal), and the recoveries
\* on_signal goes on to (repair_error in the repair arm, on_error
\* elsewhere), so a stop signal runs the recovery a failure in the same
\* phase runs.
UPDATER_SIGNALS == {"TERM", "INT", "HUP"}
ON_SIGNAL_RECOVERY == {"on_error", "repair_error"}
\* The phase in which on_signal returns: the run goes on and finalize
\* writes its records.
ON_SIGNAL_RETURN_PHASE == "finalize"
\* The recovery entry points. Each one first runs begin_recovery, which
\* ignores these signals, as on_signal does first: a stop signal during a
\* recovery does not end the updater.
RECOVERY_FUNCTIONS == {"on_error", "fail_deps", "fail_build", "fail_ready", "repair_error"}
SIGNALS_IGNORED_IN_RECOVERY == {"TERM", "INT", "HUP"}
\* deploy/install.sh: the traps of the installer's top level. Each stop
\* signal runs report_failure (on_stop_signal), as ERR does.
INSTALLER_TRAPS == {"ERR", "TERM", "INT", "HUP"}
\* deploy/install.sh install_updater: isomux-update@.service runs the
\* updater as a oneshot with no KillMode, so a stop or a reboot TERMs the
\* whole control group (the deps installer too).
UPDATE_UNIT_TYPE == "oneshot"
\* deploy/install.sh install_service: isomux.service restarts always and is
\* wanted by multi-user.target, so a reboot starts it from the disk.
SERVICE_RESTART == "always"
SERVICE_WANTED_BY == "multi-user.target"
\* END CONFORMANCE

(***************************************************************************)
(* Parameters. The .cfg files give them values.                            *)
(***************************************************************************)
CONSTANTS
    NewGood,          \* the new release answers /readyz on a coherent world
    NewPinsNewBun,    \* the new release pins another Bun than the old one
    OldRunsOnNewBun,  \* the old release runs on the new Bun
    StateBackCompat,  \* the old release reads state the new one wrote; if
                      \* not, the new one copies it at its first boot
    Claimed,          \* the office has an owner (install_packages leaves caddy alone)
    InitShapes,       \* the boxes a run can start on (see Init)
    MaxRuns,          \* updater runs in all (the first and the retries)
    MaxFaults,        \* steps that fail (the ERR path)
    MaxKills,         \* SIGKILLs of the updater, with or without a power loss
    MaxTerms,         \* stop signals (systemctl stop, Ctrl-C, a clean reboot)
    MaxReboots        \* reboots while no updater runs (the boot after a TERM)

ASSUME NewGood \in BOOLEAN /\ NewPinsNewBun \in BOOLEAN
ASSUME OldRunsOnNewBun \in BOOLEAN /\ StateBackCompat \in BOOLEAN /\ Claimed \in BOOLEAN
ASSUME InitShapes \subseteq {"fresh", "untagged", "unsynced"}
ASSUME \A n \in {MaxRuns, MaxFaults, MaxKills, MaxTerms, MaxReboots} : n \in Nat

\* The model's names for the firewall rules: the two web rules and the SSH
\* rule configure_firewall opens and records.
Http == "80/tcp"
Https == "443/tcp"
Ssh == "22/tcp"
ASSUME WEB_RULES = {Http, Https}
AllRules == {Http, Https, Ssh}
\* The rules a firewall-ports record names: kind=install records the web
\* rules and the SSH port, kind=backfill only the web rules.
RecRules(rec) == CASE rec = "install" -> AllRules
                   [] rec = "backfill" -> WEB_RULES
                   [] OTHER -> {}

\* The model's phases are update.sh's.
ModelPhases == {"validate", "fetch", "deps", "checkout", "install", "build",
                "stop", "start", "readiness", "finalize"}
ASSUME {PHASES[i] : i \in 1..Len(PHASES)} = ModelPhases
ASSUME {REPAIR_PHASES[i] : i \in 1..Len(REPAIR_PHASES)} = {"deps", "restart", "readiness", "finalize"}
ASSUME REPAIR_ERROR_RESTORES = "restore_repair_tag"
\* A stop signal goes to the handler a failure takes (Term), returns in
\* finalize, and is ignored in a recovery.
ASSUME ON_SIGNAL_RECOVERY = {"on_error", "repair_error"}
ASSUME ON_SIGNAL_RETURN_PHASE = "finalize"
ASSUME SIGNALS_IGNORED_IN_RECOVERY = UPDATER_SIGNALS
\* The installer runs report_failure on a stop signal (F4, fixed in code).
ASSUME "TERM" \in INSTALLER_TRAPS /\ "TERM" \in UPDATER_SIGNALS
\* A stop of the update unit TERMs the whole control group, and a reboot
\* starts the office from the disk (Kill, Term, Boot).
ASSUME UPDATE_UNIT_TYPE = "oneshot" /\ SERVICE_RESTART = "always"
ASSUME SERVICE_WANTED_BY = "multi-user.target"

Releases == {"Old", "New"}
\* The Bun a release pins.
Pin(r) == IF r = "New" /\ NewPinsNewBun THEN "NewBun" ELSE "OldBun"
BunOk(r, b) == b = Pin(r) \/ (r = "Old" /\ OldRunsOnNewBun)

(***************************************************************************)
(* State.                                                                  *)
(***************************************************************************)
VARIABLES
    \* The disk: the service checkout ($REPO_DIR), its release tag ref,
    \* node_modules, the live-served ui/dist, $BUN and the Bun versions kept.
    checkout, tag, nm, ui, bun, bunDir,
    \* The office service: running or not, the world it loaded at its start
    \* (code, node_modules, Bun), whether it answers /readyz, and the newest
    \* release whose boot migrated the state root.
    svcOn, loaded, svcReady, stateV,
    \* The small state copy (SMALL_STATE_COPY): "none", "good", or "stale"
    \* once people used the office after it was made; and the mark of a
    \* restore that has begun (SMALL_STATE_MARK): the state is half old.
    copy, mark,
    \* Root-owned records in STATUS_DIR: installed-release, previous-release,
    \* deps-synced, the installed updater copy, and the journal of F1.
    instRel, prevRel, depsSynced, updater, journal,
    \* status.json / progress.json: "none", "running", or the claim of the
    \* last run's final message. The outcome.json note (its messages and
    \* the action notes it keeps for its target), and the note the
    \* running office read at its boot.
    status, outcome, shownNote,
    \* ufw: active, its allow rules, FIREWALL_PORTS_FILE's kind.
    ufwOn, rules, fwRecord,
    \* caddy: active, enabled, masked; pSnap is the snapshot file
    \* (CADDY_SNAPSHOT_FILE, F4).
    cActive, cEnabled, cMasked, pSnap,
    \* The updater process (and its deps installer child).
    \* noop: what the already-on-target check found ("none": it did not
    \* run or found nothing; "down": the office did not answer; "lag": a
    \* record lags).
    pc, arm, oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart,
    rbKind, failPhase, iSnap, iMasked, iMsgs, sig,
    \* History and budgets.
    runs, faults, kills, terms, reboots, lastEnd, runClean, newFailed,
    broken, restoredFor, init0,
    \* A restore put a copy back over newer work, though the office answered on
    \* a whole release when the run began.
    lostWork, wasWhole

disk == <<checkout, tag, nm, ui, bun, bunDir>>
office == <<svcOn, loaded, svcReady, stateV, copy, mark>>
records == <<instRel, prevRel, depsSynced, updater, journal>>
notes == <<status, outcome, shownNote>>
fw == <<ufwOn, rules, fwRecord>>
proxy == <<cActive, cEnabled, cMasked, pSnap>>
proc == <<pc, arm, oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart,
          rbKind, failPhase, iSnap, iMasked, iMsgs, sig>>
hist == <<runs, faults, kills, terms, reboots, lastEnd, runClean, newFailed,
          broken, restoredFor, init0, lostWork, wasWhole>>
vars == <<disk, office, records, notes, fw, proxy, proc, hist>>

\* A snapshot, the journal: a set with one record, or {} for none.
Snap(set) == CHOOSE x \in set : TRUE

\* The installer's messages that note an action (outcome_note); the others
\* are conditions (outcome_add), which each sync checks again.
ActionNotes == {"restored"}
\* write_update_outcome with this sync's messages m: the notes an earlier
\* sync kept for the same target stay (F7).
OutcomeWrite(m) ==
    LET kept == (IF outcome.target = "New" THEN outcome.kept ELSE {})
                \cup (m \cap ActionNotes)
    IN [target |-> "New", msgs |-> kept \cup m, kept |-> kept]

NoWorld == [code |-> "none", nm |-> "none", bun |-> "none"]
DiskWorld == [code |-> checkout, nm |-> nm, bun |-> bun]
Coherent(w) == w.code \in Releases /\ w.nm = w.code /\ BunOk(w.code, w.bun)
CopyThere == copy # "none"
\* The disk holds release r whole: what a reboot loads, and the UI it serves.
DiskIs(r) == checkout = r /\ nm = r /\ ui = r /\ BunOk(r, bun)
Up == svcOn /\ svcReady /\ Coherent(loaded)
UpOn(r) == Up /\ loaded.code = r
\* office_answers in update.sh: the unit runs and /readyz answers. The code
\* cannot see whether the world the office loaded is whole.
Answers == svcOn /\ svcReady

Quiet == pc = "idle"

(***************************************************************************)
(* The steps of the updater. Each pc is one command that changes the disk, *)
(* the service or a record.                                                *)
(***************************************************************************)
InstallerPcs == {"i_snap", "i_mask", "i_apt", "i_unmask", "i_restore",
                 "i_backfill", "i_fw", "i_rest", "i_out"}
RollbackPcs == {"rb_stop", "rb_keep", "rb_state", "rb_drop", "rb_bun", "rb_checkout", "rb_install", "rb_build",
                "rb_start", "rb_ready"}
RepairErrorPcs == {"re_tag", "re_stop", "re_start"}
HandlerPcs == RollbackPcs \cup RepairErrorPcs

\* The phase update.sh is in at each pc (enter_phase), for on_error.
PhaseOf(p) ==
    CASE p \in {"validate", "settle"} -> "validate"
      [] p \in {"fetch", "tagref"} -> "fetch"
      [] p \in {"journal", "bun", "r_bun"} \cup InstallerPcs -> "deps"
      [] p \in {"checkout1", "checkout2"} -> "checkout"
      [] p \in {"install1", "install2"} -> "install"
      [] p \in {"build1", "build2"} -> "build"
      [] p \in {"stop", "j_built", "st_state"} -> "stop"
      [] p = "start" -> "start"
      [] p \in {"ready", "r_ready"} -> "readiness"
      [] p \in {"r_stop", "r_start"} -> "restart"
      [] OTHER -> "finalize"

\* The pcs where a step can fail. A record write in finalize is guarded
\* and fails only as a warning, which the model leaves out; the updater
\* refresh (mktemp, the write, install) is guarded too, and its failure
\* leaves the installed updater as it was. restore_caddy_state, the outcome write and the backfill are
\* guarded or best effort.
FaultPcs == {"fetch", "bun", "i_apt", "i_fw", "i_rest", "checkout1", "checkout2",
             "install1", "install2", "build1", "build2", "stop", "st_state", "start",
             "ready", "fin_refresh", "r_fin_refresh", "r_bun", "r_stop", "r_start", "r_ready",
             "rb_stop", "rb_keep", "rb_state", "rb_bun", "rb_checkout", "rb_install", "rb_build",
             "rb_start", "rb_ready", "re_tag", "re_start"}

\* The finalize steps in the code's order (FINALIZE_ORDER and
\* REPAIR_FINALIZE_ORDER), each the model's pc for that function.
MoveFinPc == [record_deps_synced |-> "fin_deps", record_installed_release |-> "fin_inst",
              record_previous_release |-> "fin_prev", prune_bun |-> "fin_prune",
              refresh_installed_updater |-> "fin_refresh", clear_update_journal |-> "fin_journal",
              drop_small_state |-> "fin_copy", prune_replaced_state |-> "fin_kept"]
RepairFinPc == [record_deps_synced |-> "r_fin_deps", record_installed_release |-> "r_fin_inst",
                refresh_installed_updater |-> "r_fin_refresh"]
MoveFin == [i \in 1..Len(FINALIZE_ORDER) |-> MoveFinPc[FINALIZE_ORDER[i]]] \o <<"done">>
RepairFin == [i \in 1..Len(REPAIR_FINALIZE_ORDER) |-> RepairFinPc[REPAIR_FINALIZE_ORDER[i]]] \o <<"r_done">>
NextIn(s, p) == LET i == CHOOSE j \in 1..Len(s) : s[j] = p IN s[i + 1]

(***************************************************************************)
(* Helpers.                                                                *)
(***************************************************************************)
StopSvc == /\ svcOn' = FALSE /\ svcReady' = FALSE /\ loaded' = NoWorld
           /\ UNCHANGED <<stateV, copy, mark, shownNote>>

\* systemctl start: the process loads the code, node_modules and Bun on the
\* disk. A new release migrates the state at its boot. It answers /readyz on
\* a coherent world when its release is good and reads the state; on an
\* incoherent world it may or may not.
StartSvc ==
    LET w == DiskWorld
        sv == IF w.code = "New" THEN "New" ELSE stateV
        \* Half a restore (the mark) is no state of either release.
        readable == ~mark /\ (~(w.code = "Old" /\ sv = "New") \/ StateBackCompat)
    IN /\ svcOn' = TRUE /\ loaded' = w /\ stateV' = sv /\ UNCHANGED mark
       \* server/state-before-update.ts: the new release's first boot on old
       \* state copies it first; never over a copy, never under the mark.
       /\ copy' = IF ~StateBackCompat /\ w.code = "New" /\ stateV = "Old" /\ ~CopyThere /\ ~mark
                  THEN "good" ELSE copy
       /\ svcReady' \in IF Coherent(w)
                        THEN IF mark THEN BOOLEAN ELSE {(w.code = "Old" \/ NewGood) /\ readable}
                        ELSE BOOLEAN
       \* server/update-checker.ts reads outcome.json once at boot and shows
       \* it only for the release it runs, with at least one message.
       /\ shownNote' = IF outcome.target = w.code THEN outcome.msgs ELSE {}

\* report_failure in install.sh: unmask a caddy this run masked, and put
\* caddy back as the snapshot found it.
ReportFailure ==
    /\ IF iSnap # {}
       THEN /\ cActive' = Snap(iSnap).a /\ cEnabled' = Snap(iSnap).e
            /\ cMasked' = (cMasked /\ ~iMasked)
       ELSE /\ cMasked' = (cMasked /\ ~iMasked)
            /\ UNCHANGED <<cActive, cEnabled>>
    /\ UNCHANGED pSnap

\* A run ends: the final status, the end kind, and whether a later run must
\* treat the box as broken (a kill, or a recovery that failed).
EndRunC(claim, clean) ==
    /\ pc' = "idle"
    /\ status' = claim
    /\ lastEnd' = "end"
    /\ broken' = IF claim = "recoveryFailed" THEN TRUE
                 ELSE IF clean THEN FALSE ELSE broken
\* A clean run that ends clears "broken": Converges holds it to landing.
EndRun(claim) == EndRunC(claim, runClean)

\* The updater knows the box is the world it started from only when this
\* run wrote the journal and the office runs: then the deps and build arms
\* touch nothing but what this run changed. Otherwise (a journal from an
\* earlier run, or the office down) they roll back in full.
OldWorldKnown == ~inherited /\ svcOn /\ ~CopyThere

\* on_error in update.sh: where a failure (or a stop
\* signal) at pc p goes. Returns the next pc; the effects are in Fail.
\* The recovery an arm of ON_ERROR_ARMS or REPAIR_ERROR_ARMS names for a
\* phase, or "die" for a plain die.
ArmOf(arms, ph) ==
    IF \E a \in arms : a[1] = ph THEN (CHOOSE a \in arms : a[1] = ph)[2] ELSE "die"
Handler(p) ==
    \* Every finalize step is guarded: its failure is a warning, and the run
    \* goes on to the next step, in both arms. (finalize has no ERR trap in
    \* main, ERR_TRAP_OFF_PHASE, so an unguarded step would exit with no
    \* final status.)
    IF PhaseOf(p) = ERR_TRAP_OFF_PHASE /\ p \notin HandlerPcs THEN "continue"
    \* repair_error traps every other failure of the repair arm
    \* (REPAIR_PHASES); it first runs REPAIR_ERROR_RESTORES (the re_tag step).
    ELSE IF arm = "repair" /\ PhaseOf(p) \in {REPAIR_PHASES[i] : i \in 1..Len(REPAIR_PHASES)}
       /\ p \notin HandlerPcs
    THEN "re_tag"
    ELSE IF p \in HandlerPcs THEN "recoveryFailed"
    ELSE CASE ArmOf(ON_ERROR_ARMS, PhaseOf(p)) = "fail_deps" ->
                IF OldWorldKnown THEN "d_bun" ELSE "rb_stop"
           [] ArmOf(ON_ERROR_ARMS, PhaseOf(p)) = "fail_build" ->
                IF OldWorldKnown THEN "rb_bun" ELSE "rb_stop"
           [] ArmOf(ON_ERROR_ARMS, PhaseOf(p)) = "fail_ready" -> "rb_stop"
           \* The plain dies.
           [] OTHER -> "early"

\* Go to the handler of pc p. The finals end the run with that claim.
GoHandler(p) ==
    LET h == Handler(p) IN
    /\ failPhase' = PhaseOf(p)
    /\ CASE h \in {"recoveryFailed", "early"} ->
              EndRunC(h, FALSE) /\ UNCHANGED rbKind
         [] h = "continue" ->
              /\ pc' = NextIn(IF p \in {MoveFin[i] : i \in 1..Len(MoveFin)} THEN MoveFin ELSE RepairFin, p)
              /\ UNCHANGED <<status, lastEnd, broken, rbKind>>
         [] h = "rb_bun" -> pc' = "rb_bun" /\ rbKind' = "build" /\ UNCHANGED <<status, lastEnd, broken>>
         [] h = "rb_stop" -> pc' = "rb_stop" /\ rbKind' = "ready" /\ UNCHANGED <<status, lastEnd, broken>>
         [] OTHER -> pc' = h /\ UNCHANGED <<status, lastEnd, broken, rbKind>>

(***************************************************************************)
(* Init. "fresh": the box runs the old release, installed and recorded.    *)
(* "untagged" and "unsynced": an older updater moved the checkout to the   *)
(* new release without recording its tag, or without recording its deps   *)
(* sync; the shapes the repair arm exists for.                             *)
(***************************************************************************)
Init ==
    \E shape \in InitShapes, fwShape \in {"intact", "drift", "ufwOff", "unrecorded"},
      ca \in BOOLEAN :
      LET r == IF shape = "fresh" THEN "Old" ELSE "New" IN
      /\ shape # "fresh" => NewGood
      /\ checkout = r /\ tag = (shape = "unsynced") /\ nm = r /\ ui = r
      /\ bun = Pin(r) /\ bunDir = {Pin(r)}
      /\ svcOn = TRUE /\ loaded = [code |-> r, nm |-> r, bun |-> Pin(r)]
      /\ svcReady = TRUE /\ stateV = r /\ copy = "none" /\ mark = FALSE
      /\ instRel = "Old" /\ prevRel = "none"
      /\ depsSynced = IF shape = "untagged" THEN "New" ELSE "Old"
      \* An older updater refreshed its installed copy from the release it
      \* moved to.
      /\ updater = r
      /\ journal = {}
      /\ status = "none"
      /\ outcome = [target |-> "none", msgs |-> {}, kept |-> {}]
      /\ shownNote = {}
      \* The firewall: as the installer left it, with a recorded rule the
      \* operator removed, with ufw off, or from before the record existed.
      /\ ufwOn = (fwShape # "ufwOff")
      /\ rules = IF fwShape = "drift" THEN AllRules \ {Ssh} ELSE AllRules
      /\ fwRecord = IF fwShape = "unrecorded" THEN "none" ELSE "install"
      /\ cActive = ca /\ cEnabled = ca /\ cMasked = FALSE /\ pSnap = {}
      /\ pc = "idle" /\ arm = "none" /\ oldCommit = "none" /\ oldBun = "none"
      /\ inherited = FALSE
      /\ hadTag = FALSE /\ needDeps = FALSE /\ needBun = FALSE /\ noop = "none"
      /\ prevAtStart = "none"
      /\ rbKind = "none" /\ failPhase = "none" /\ iSnap = {} /\ iMasked = FALSE
      /\ iMsgs = {} /\ sig = FALSE
      /\ runs = 0 /\ faults = 0 /\ kills = 0 /\ terms = 0 /\ reboots = 0
      /\ lastEnd = "none" /\ runClean = TRUE /\ newFailed = FALSE /\ broken = FALSE
      /\ restoredFor = FALSE /\ lostWork = FALSE /\ wasWhole = FALSE
      /\ init0 = [shape |-> shape, ufw |-> ufwOn, rules |-> rules,
                  ca |-> ca]

(***************************************************************************)
(* A run starts: isomux-update@<tag>.service runs the installed updater.   *)
(***************************************************************************)
\* code: scripts/update.sh main
StartRun ==
    /\ Quiet /\ runs < MaxRuns
    /\ pc' = "validate" /\ runs' = runs + 1
    /\ status' = "running" /\ runClean' = TRUE /\ newFailed' = FALSE /\ sig' = FALSE
    /\ iSnap' = {} /\ iMasked' = FALSE /\ iMsgs' = {} /\ rbKind' = "none"
    /\ failPhase' = "none" /\ arm' = "none"
    \* Days can pass before a run: an office that answers was used since.
    /\ copy' = IF CopyThere /\ Answers THEN "stale" ELSE copy
    \* The journal's built line is the proof the updater goes by.
    /\ wasWhole' = (Up /\ ~mark /\ DiskIs(loaded.code)
                    /\ (journal # {} => loaded.code \in {Snap(journal).from, Snap(journal).built}))
    /\ UNCHANGED <<disk, svcOn, loaded, svcReady, stateV, mark, records, outcome, shownNote, fw, proxy,
                   oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart,
                   faults, kills, terms, reboots, lastEnd, broken, restoredFor, init0, lostWork>>

(***************************************************************************)
(* The steps. Each names its code on a `code:` line.                       *)
(***************************************************************************)
\* code: scripts/update.sh git_validate
Validate ==
    /\ pc = "validate"
    \* With a journal, a half checkout is the updater's own: the run finishes
    \* or rolls it back (checkout --force, git clean) instead of refusing.
    /\ IF checkout = "Mixed" /\ journal = {}
       THEN \* "checkout is dirty ... refusing to update over local changes"
            EndRun("dirty") /\ UNCHANGED <<journal, oldCommit, oldBun, inherited, prevAtStart>>
       ELSE \* settle_small_state: an office that answers on a clean checkout
            \* with the Bun it pins becomes the release to go back to.
            \* A journal that names a release that makes the copy itself: an
            \* earlier run took it over, so the copy only goes.
            LET taken == journal # {} /\ CopyThere /\ ~mark /\ Snap(journal).from = "New"
                accept == journal # {} /\ CopyThere /\ ~mark /\ ~taken /\ Answers
                          /\ checkout \in {Snap(journal).from, Snap(journal).built}
                          /\ checkout \in Releases /\ bun = Pin(checkout)
                leftover == journal = {} /\ CopyThere /\ ~mark
            IN
            /\ pc' = IF accept \/ taken \/ leftover THEN "settle" ELSE "fetch"
            /\ journal' = IF accept THEN {[from |-> checkout, bun |-> bun, built |-> checkout]} ELSE journal
            \* The journal of an earlier run names where the update came from.
            /\ inherited' = (journal # {})
            /\ oldCommit' = IF journal' # {} THEN Snap(journal').from ELSE checkout
            /\ oldBun' = IF journal' # {} THEN Snap(journal').bun ELSE bun
            \* git_release_gate: PREV_RELEASE is the installed-release record.
            /\ prevAtStart' = instRel
            /\ UNCHANGED <<status, lastEnd, broken>>
    /\ UNCHANGED <<disk, office, instRel, prevRel, depsSynced, updater, outcome, shownNote, fw, proxy, arm, hadTag,
                   needDeps, needBun, noop, rbKind, failPhase, iSnap, iMasked, iMsgs, sig,
                   runs, faults, kills, terms, reboots, runClean, newFailed,
                   restoredFor, init0, lostWork, wasWhole>>

\* code: scripts/update.sh settle_small_state
Settle ==
    /\ pc = "settle" /\ pc' = "fetch" /\ copy' = "none"
    /\ UNCHANGED <<disk, svcOn, loaded, svcReady, stateV, mark, records, notes, fw, proxy, arm, oldCommit, oldBun, inherited,
                   hadTag, needDeps, needBun, noop, prevAtStart, rbKind, failPhase,
                   iSnap, iMasked, iMsgs, sig, hist>>

\* The trust fetch of the tag. Nothing to undo.
\* code: scripts/update.sh main
Fetch ==
    /\ pc = "fetch" /\ pc' = "tagref"
    /\ UNCHANGED <<disk, office, records, notes, fw, proxy, arm, oldCommit, oldBun, inherited,
                   hadTag, needDeps, needBun, noop, prevAtStart, rbKind, failPhase,
                   iSnap, iMasked, iMsgs, sig, hist>>

\* git_prepare: update-ref writes the tag before the already-on-target test
\* (the provisional tag), then the arm is chosen.
\* code: scripts/update.sh git_prepare
TagRef ==
    /\ pc = "tagref"
    /\ hadTag' = tag /\ tag' = TRUE
    /\ LET repair == oldCommit = "New" /\ journal = {}
           nd == depsSynced # "New"
           nb == NewPinsNewBun /\ bun # "NewBun"
       IN IF repair
          THEN /\ arm' = "repair" /\ needDeps' = nd /\ needBun' = nb
               /\ IF tag /\ ~nd /\ ~nb
                  THEN \* The exit checks that the office answers (else the
                       \* restart) and that the records name the release (else
                       \* the finalize alone, with no restart).
                       IF ~Answers
                       THEN pc' = "r_stop" /\ noop' = "down" /\ UNCHANGED <<status, lastEnd, broken>>
                       ELSE IF instRel # "New" \/ updater # "New"
                       THEN pc' = RepairFin[1] /\ noop' = "lag" /\ UNCHANGED <<status, lastEnd, broken>>
                       ELSE \* "already on X; nothing to do"
                            EndRun("already") /\ noop' = "none"
                  ELSE /\ pc' = IF nb THEN "r_bun" ELSE IF nd THEN "i_snap" ELSE "r_stop"
                       /\ noop' = "none"
                       /\ UNCHANGED <<status, lastEnd, broken>>
          ELSE /\ arm' = "move" /\ needDeps' = TRUE /\ needBun' = nb /\ noop' = "none"
               /\ pc' = "journal"
               /\ UNCHANGED <<status, lastEnd, broken>>
    /\ UNCHANGED <<checkout, nm, ui, bun, bunDir, office, records, outcome, shownNote,
                   fw, proxy, oldCommit, oldBun, inherited, prevAtStart, rbKind, failPhase,
                   iSnap, iMasked, iMsgs, sig, runs, faults, kills, terms, reboots,
                   runClean, newFailed, restoredFor, init0, lostWork, wasWhole>>

\* Record where the update came from, before the first change (F1).
\* code: scripts/update.sh git_prepare
Journal ==
    /\ pc = "journal" /\ pc' = "bun"
    /\ journal' = IF journal = {} THEN {[from |-> oldCommit, bun |-> oldBun, built |-> "none"]}
                  \* The built line of an earlier run goes before any change.
                  ELSE {[Snap(journal) EXCEPT !.built = "none"]}
    \* So does the record of an earlier sync for the target.
    /\ depsSynced' = IF depsSynced = "New" THEN "none" ELSE depsSynced
    /\ UNCHANGED <<disk, office, instRel, prevRel, updater, notes, fw, proxy,
                   arm, oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart,
                   rbKind, failPhase, iSnap, iMasked, iMsgs, sig, hist>>

\* sync_bun: the target's installer in Bun mode switches $BUN.
\* code: scripts/update.sh sync_bun
SyncBun ==
    /\ pc \in {"bun", "r_bun"}
    /\ IF NewPinsNewBun /\ bun # "NewBun"
       THEN bun' = "NewBun" /\ bunDir' = bunDir \cup {"NewBun"}
       ELSE UNCHANGED <<bun, bunDir>>
    /\ pc' = IF pc = "bun" \/ needDeps THEN "i_snap" ELSE "r_stop"
    /\ UNCHANGED <<checkout, tag, nm, ui, office, records, notes, fw, proxy, arm,
                   oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind,
                   failPhase, iSnap, iMasked, iMsgs, sig, hist>>

\* The target's install.sh with ISOMUX_DEPS_ONLY=1 (deps_only).
\* code: deploy/install.sh snapshot_caddy_state
ISnap ==
    /\ pc = "i_snap" /\ pc' = "i_mask"
    \* A file an earlier sync left wins over the live state (F4).
    /\ LET s == IF pSnap # {} THEN pSnap
                ELSE {[a |-> cActive, e |-> cEnabled]}
       IN /\ iSnap' = s
          /\ pSnap' = s
    /\ UNCHANGED <<disk, office, records, notes, fw, cActive, cEnabled, cMasked,
                   arm, oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart,
                   rbKind, failPhase, iMasked, iMsgs, sig, hist>>

\* install_packages: when every package is present and Caddy is at its pin,
\* a dependency sync returns early (no mask, no apt). Otherwise, on a box
\* whose claim it cannot verify, it stops, disables and masks caddy before
\* apt.
\* code: deploy/install.sh install_packages
IMask ==
    /\ pc = "i_mask"
    /\ \E aptNeeded \in BOOLEAN :
         IF ~aptNeeded
         THEN pc' = "i_restore" /\ UNCHANGED <<cActive, cEnabled, cMasked, iMasked>>
         ELSE /\ pc' = "i_apt"
              /\ IF ~Claimed
                 THEN cActive' = FALSE /\ cEnabled' = FALSE /\ cMasked' = TRUE /\ iMasked' = TRUE
                 ELSE UNCHANGED <<cActive, cEnabled, cMasked, iMasked>>
    /\ UNCHANGED <<disk, office, records, notes, fw, pSnap, arm, oldCommit, oldBun, inherited,
                   hadTag, needDeps, needBun, noop, prevAtStart, rbKind, failPhase, iSnap,
                   iMsgs, sig, hist>>

\* apt: on a claimed box, a caddy upgrade may start the proxy.
\* code: deploy/install.sh install_packages
IApt ==
    /\ pc = "i_apt" /\ pc' = "i_unmask"
    /\ IF ~cMasked THEN cActive' \in {cActive, TRUE} ELSE UNCHANGED cActive
    /\ UNCHANGED <<disk, office, records, notes, fw, cEnabled, cMasked, pSnap, arm,
                   oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind,
                   failPhase, iSnap, iMasked, iMsgs, sig, hist>>

\* install_packages: unmask, stop and disable what it masked.
\* code: deploy/install.sh install_packages
IUnmask ==
    /\ pc = "i_unmask" /\ pc' = "i_restore"
    /\ IF iMasked
       THEN cMasked' = FALSE /\ cActive' = FALSE /\ cEnabled' = FALSE /\ iMasked' = FALSE
       ELSE UNCHANGED <<cActive, cEnabled, cMasked, iMasked>>
    /\ UNCHANGED <<disk, office, records, notes, fw, pSnap, arm, oldCommit, oldBun, inherited,
                   hadTag, needDeps, needBun, noop, prevAtStart, rbKind, failPhase, iSnap,
                   iMsgs, sig, hist>>

\* restore_caddy_state: put caddy back as the snapshot found it, and unmask a
\* caddy an earlier run left masked (F4). The code keeps a mask the snapshot
\* found; the model's boxes start with none (Init).
\* code: deploy/install.sh restore_caddy_state
IRestore ==
    /\ pc = "i_restore" /\ pc' = "i_backfill"
    /\ cActive' = Snap(iSnap).a /\ cEnabled' = Snap(iSnap).e
    /\ cMasked' = FALSE
    /\ pSnap' = {} /\ iSnap' = {}
    /\ UNCHANGED <<disk, office, records, notes, fw, arm, oldCommit, oldBun, inherited, hadTag,
                   needDeps, needBun, noop, prevAtStart, rbKind, failPhase, iMasked, iMsgs,
                   sig, hist>>

\* backfill_firewall_record: an install from before the record adopts the
\* web rules when both are open on an active ufw.
\* code: deploy/install.sh backfill_firewall_record
IBackfill ==
    /\ pc = "i_backfill" /\ pc' = "i_fw"
    /\ fwRecord' = IF fwRecord = "none" /\ ufwOn /\ WEB_RULES \subseteq rules
                   THEN "backfill" ELSE fwRecord
    /\ UNCHANGED <<disk, office, records, notes, ufwOn, rules, proxy, arm, oldCommit,
                   oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind, failPhase,
                   iSnap, iMasked, iMsgs, sig, hist>>

\* restore_recorded_firewall_rules: one `ufw allow` per missing recorded
\* rule; an inactive ufw stays inactive, with a message.
\* code: deploy/install.sh restore_recorded_firewall_rules
IFw ==
    /\ pc = "i_fw"
    /\ IF ~ufwOn
       THEN /\ pc' = "i_rest" /\ iMsgs' = iMsgs \cup (IF fwRecord # "none" THEN {"ufwOff"} ELSE {})
            /\ UNCHANGED <<rules, restoredFor>>
       ELSE IF RecRules(fwRecord) \subseteq rules
            THEN pc' = "i_rest" /\ UNCHANGED <<rules, iMsgs, restoredFor>>
            ELSE \E r \in RecRules(fwRecord) \ rules :
                   /\ rules' = rules \cup {r} /\ pc' = "i_fw"
                   /\ iMsgs' = iMsgs \cup {"restored"} /\ restoredFor' = TRUE
    \* F7: outcome_note writes the note of a restored rule at once, so a sync
    \* that stops after it still tells.
    /\ IF "restored" \in iMsgs' \ iMsgs
       THEN outcome' = OutcomeWrite(iMsgs')
       ELSE UNCHANGED outcome
    /\ UNCHANGED <<disk, office, records, status, shownNote, ufwOn, fwRecord, proxy, arm, oldCommit,
                   oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind, failPhase,
                   iSnap, iMasked, sig, runs, faults, kills, terms, reboots, lastEnd,
                   runClean, newFailed, broken, init0, lostWork, wasWhole>>

\* The unguarded steps between the firewall and the outcome
\* (install_browser, configure_codex_sandbox, configure_bwrap_apparmor,
\* configure_user_manager, the Caddyfile migration): a failure here dies
\* before outcome.json is written. They change nothing the model holds.
\* code: deploy/install.sh install_browser
IRest ==
    /\ pc = "i_rest" /\ pc' = "i_out"
    /\ UNCHANGED <<disk, office, records, notes, fw, proxy, arm, oldCommit, oldBun, inherited,
                   hadTag, needDeps, needBun, noop, prevAtStart, rbKind, failPhase, iSnap,
                   iMasked, iMsgs, sig, hist>>

\* write_update_outcome: outcome.json names the target and this sync's
\* messages, with the action notes an earlier sync kept for the same target.
\* code: deploy/install.sh write_update_outcome
IOut ==
    /\ pc = "i_out"
    /\ outcome' = OutcomeWrite(iMsgs)
    /\ pc' = IF arm = "move" THEN "checkout1" ELSE "r_stop"
    /\ UNCHANGED <<disk, office, records, status, shownNote, fw, proxy, arm, oldCommit,
                   oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind, failPhase,
                   iSnap, iMasked, iMsgs, sig, hist>>

\* git_state: the journal's built line, written while the office is stopped,
\* before the target starts.
\* code: scripts/update.sh write_update_journal
Built ==
    /\ pc = "j_built" /\ pc' = IF mark THEN "st_state" ELSE "start"
    /\ journal' = {[Snap(journal) EXCEPT !.built = checkout]}
    /\ UNCHANGED <<disk, office, instRel, prevRel, depsSynced, updater, notes, fw, proxy, arm,
                   oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind,
                   failPhase, iSnap, iMasked, iMsgs, sig, hist>>

\* git checkout --detach: the working tree changes file by file.
\* code: scripts/update.sh git_prepare
Checkout ==
    /\ \/ pc = "checkout1" /\ pc' = "checkout2" /\ checkout' = IF checkout = "New" THEN "New" ELSE "Mixed"
       \/ pc = "checkout2" /\ pc' = "install1" /\ checkout' = "New"
    /\ UNCHANGED <<tag, nm, ui, bun, bunDir, office, records, notes, fw, proxy, arm,
                   oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind,
                   failPhase, iSnap, iMasked, iMsgs, sig, hist>>

\* bun install --frozen-lockfile: node_modules changes package by package.
\* code: scripts/update.sh git_prepare
Install ==
    /\ \/ pc = "install1" /\ pc' = "install2" /\ nm' = IF nm = "New" THEN "New" ELSE "Dirty"
       \/ pc = "install2" /\ pc' = "build1" /\ nm' = "New"
    /\ UNCHANGED <<checkout, tag, ui, bun, bunDir, office, records, notes, fw, proxy, arm,
                   oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind,
                   failPhase, iSnap, iMasked, iMsgs, sig, hist>>

\* bun run build:ui: scripts/publish-ui-dist.ts renames the entry files
\* last, so ui/dist turns new in one step; the extension build follows.
\* code: scripts/update.sh git_prepare
Build ==
    /\ \/ pc = "build1" /\ pc' = "build2" /\ ui' = "New"
       \/ pc = "build2" /\ pc' = "stop" /\ UNCHANGED ui
    /\ UNCHANGED <<checkout, tag, nm, bun, bunDir, office, records, notes, fw, proxy, arm,
                   oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind,
                   failPhase, iSnap, iMasked, iMsgs, sig, hist>>

\* svc stop + wait_inactive.
\* code: scripts/update.sh wait_inactive
Stop ==
    /\ pc \in {"stop", "r_stop"}
    /\ StopSvc
    /\ pc' = IF pc = "r_stop" THEN "r_start" ELSE "j_built"
    /\ UNCHANGED <<disk, records, notes, fw, proxy, arm, oldCommit, oldBun, inherited, hadTag,
                   needDeps, needBun, noop, prevAtStart, rbKind, failPhase, iSnap, iMasked,
                   iMsgs, sig, hist>>

\* git_state: a restore that a cut stopped ends before the target starts.
\* code: scripts/update.sh git_state
FinishRestore ==
    /\ pc = "st_state" /\ pc' = "start"
    /\ stateV' = "Old" /\ mark' = FALSE
    /\ UNCHANGED <<disk, svcOn, loaded, svcReady, copy, records, notes, fw, proxy, arm, oldCommit, oldBun, inherited, hadTag,
                   needDeps, needBun, noop, prevAtStart, rbKind, failPhase, iSnap, iMasked,
                   iMsgs, sig, hist>>

\* code: scripts/update.sh svc
Start ==
    /\ pc \in {"start", "r_start"}
    /\ StartSvc
    /\ pc' = IF pc = "start" THEN "ready" ELSE "r_ready"
    /\ UNCHANGED <<disk, records, status, outcome, fw, proxy, arm, oldCommit, oldBun, inherited,
                   hadTag, needDeps, needBun, noop, prevAtStart, rbKind, failPhase, iSnap,
                   iMasked, iMsgs, sig, hist>>

\* ready_poll. A new release that does not answer goes to the readiness
\* recovery (git_ready -> fail_ready, or repair_error).
\* code: scripts/update.sh ready_poll
Ready ==
    /\ pc \in {"ready", "r_ready"}
    /\ IF svcReady
       THEN /\ pc' = IF pc = "ready" THEN MoveFin[1] ELSE RepairFin[1]
            /\ UNCHANGED <<newFailed, failPhase, rbKind>>
       ELSE /\ newFailed' = (newFailed \/ loaded.code = "New")
            /\ failPhase' = "readiness"
            /\ IF pc = "ready"
               THEN pc' = "rb_stop" /\ rbKind' = "ready"
               ELSE pc' = "re_tag" /\ UNCHANGED rbKind
    /\ UNCHANGED <<disk, office, records, notes, fw, proxy, arm, oldCommit, oldBun, inherited,
                   hadTag, needDeps, needBun, noop, prevAtStart, iSnap, iMasked, iMsgs, sig,
                   runs, faults, kills, terms, reboots, lastEnd, runClean, broken,
                   restoredFor, init0, lostWork, wasWhole>>

\* git_finalize, one record per step.
\* code: scripts/update.sh git_finalize
Finalize ==
    /\ pc \in {"fin_deps", "fin_inst", "fin_prev", "fin_prune", "fin_refresh", "fin_journal", "fin_copy", "fin_kept"}
    /\ CASE pc = "fin_deps" -> depsSynced' = "New" /\ UNCHANGED <<instRel, prevRel, updater, journal, bunDir>>
         [] pc = "fin_inst" -> instRel' = "New" /\ UNCHANGED <<depsSynced, prevRel, updater, journal, bunDir>>
         [] pc = "fin_prev" ->
              /\ prevRel' = IF prevAtStart \in Releases /\ prevAtStart # "New" THEN prevAtStart ELSE prevRel
              /\ UNCHANGED <<depsSynced, instRel, updater, journal, bunDir>>
         [] pc = "fin_prune" ->
              \* prune_bun keeps the Bun $BUN runs and OLD_BUN_VERSION.
              bunDir' = bunDir \cap {bun, oldBun} /\ UNCHANGED <<depsSynced, instRel, prevRel, updater, journal>>
         [] pc = "fin_refresh" -> updater' = "New" /\ UNCHANGED <<depsSynced, instRel, prevRel, journal, bunDir>>
         [] pc = "fin_journal" -> journal' = {} /\ UNCHANGED <<depsSynced, instRel, prevRel, updater, bunDir>>
         [] pc \in {"fin_copy", "fin_kept"} -> UNCHANGED <<depsSynced, instRel, prevRel, updater, journal, bunDir>>
    /\ copy' = IF pc = "fin_copy" THEN "none" ELSE copy
    /\ pc' = NextIn(MoveFin, pc)
    /\ UNCHANGED <<checkout, tag, nm, ui, bun, svcOn, loaded, svcReady, stateV, mark, notes, fw, proxy, arm, oldCommit,
                   oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind, failPhase,
                   iSnap, iMasked, iMsgs, sig, hist>>

\* write_status ok "updated OLD -> NEW".
\* code: scripts/update.sh main
Done ==
    /\ pc = "done"
    /\ EndRun("updated")
    /\ UNCHANGED <<disk, office, records, outcome, shownNote, fw, proxy, arm, oldCommit,
                   oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind, failPhase,
                   iSnap, iMasked, iMsgs, sig, runs, faults, kills, terms, reboots,
                   runClean, newFailed, restoredFor, init0, lostWork, wasWhole>>

\* The repair arm's finalize, then write_status ok.
\* code: scripts/update.sh git_prepare
RepairFinalize ==
    /\ pc \in {"r_fin_deps", "r_fin_inst", "r_fin_refresh", "r_done"}
    /\ CASE pc = "r_fin_deps" -> depsSynced' = "New" /\ UNCHANGED <<instRel, updater>>
         [] pc = "r_fin_inst" -> instRel' = "New" /\ UNCHANGED <<depsSynced, updater>>
         [] pc = "r_fin_refresh" -> updater' = "New" /\ UNCHANGED <<depsSynced, instRel>>
         [] pc = "r_done" -> UNCHANGED <<depsSynced, instRel, updater>>
    /\ IF pc = "r_done"
       THEN EndRun("repaired")
       ELSE pc' = NextIn(RepairFin, pc) /\ UNCHANGED <<status, lastEnd, broken>>
    /\ UNCHANGED <<disk, office, prevRel, journal, outcome, shownNote, fw, proxy, arm,
                   oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind,
                   failPhase, iSnap, iMasked, iMsgs, sig, runs, faults, kills, terms,
                   reboots, runClean, newFailed, restoredFor, init0, lostWork, wasWhole>>

\* on_error's deps arm: restore_bun, then die with what the run sees of the
\* service ("still running OLD" only when it answers).
\* code: scripts/update.sh fail_deps
DepsFail ==
    /\ pc = "d_bun"
    /\ IF bun # oldBun /\ oldBun \in bunDir THEN bun' = oldBun ELSE UNCHANGED bun
    \* The box is the old world again when restore_bun succeeds (it had
    \* nothing to do, or put Bun back): the journal goes, so a stale one never
    \* lets a later run take an operator's edit for its own.
    /\ journal' = IF bun = oldBun \/ oldBun \in bunDir THEN {} ELSE journal
    \* office_seen: the message says the service runs only when it answers.
    /\ EndRun(IF Answers THEN "depsUnchanged" ELSE "depsDown")
    /\ UNCHANGED <<checkout, tag, nm, ui, bunDir, office, instRel, prevRel, depsSynced,
                   updater, outcome, shownNote,
                   fw, proxy, arm, oldCommit, oldBun, inherited, hadTag, needDeps, needBun,
                   noop, prevAtStart, rbKind, failPhase, iSnap, iMasked, iMsgs, sig, runs,
                   faults, kills, terms, reboots, runClean, newFailed, restoredFor, init0, lostWork, wasWhole>>

\* fail_build and fail_ready: (stop, wait_inactive,) restore_old_code
\* (restore_bun, checkout, install, build), (start, ready_poll).
\* code: scripts/update.sh restore_old_code
Rollback ==
    /\ pc \in RollbackPcs
    /\ CASE pc = "rb_stop" ->
              /\ StopSvc
              /\ pc' = IF CopyThere THEN "rb_keep" ELSE "rb_bun"
              /\ UNCHANGED <<checkout, tag, nm, ui, bun, bunDir, journal, status, lastEnd, broken, lostWork>>
         \* restore_small_state: what it replaces is kept and the mark set,
         [] pc = "rb_keep" ->
              /\ mark' = TRUE /\ pc' = "rb_state"
              /\ lostWork' = (lostWork \/ (copy = "stale" /\ wasWhole /\ ~mark))
              /\ UNCHANGED <<disk, svcOn, loaded, svcReady, stateV, copy, shownNote, journal, status, lastEnd, broken>>
         \* then the files go back and the mark goes.
         [] pc = "rb_state" ->
              /\ stateV' = "Old" /\ mark' = FALSE /\ pc' = "rb_bun"
              /\ UNCHANGED <<disk, svcOn, loaded, svcReady, copy, shownNote, journal, status, lastEnd, broken, lostWork>>
         [] pc = "rb_bun" ->
              /\ IF bun # oldBun /\ oldBun \in bunDir THEN bun' = oldBun ELSE UNCHANGED bun
              /\ pc' = "rb_checkout"
              /\ UNCHANGED <<checkout, tag, nm, ui, bunDir, office, shownNote, journal, status, lastEnd, broken, lostWork>>
         [] pc = "rb_checkout" ->
              checkout' = oldCommit /\ pc' = "rb_install"
              /\ UNCHANGED <<tag, nm, ui, bun, bunDir, office, shownNote, journal, status, lastEnd, broken, lostWork>>
         [] pc = "rb_install" ->
              nm' = oldCommit /\ pc' = "rb_build"
              /\ UNCHANGED <<checkout, tag, ui, bun, bunDir, office, shownNote, journal, status, lastEnd, broken, lostWork>>
         [] pc = "rb_build" ->
              /\ ui' = oldCommit
              /\ IF rbKind = "build"
                 THEN \* "old version restored, service untouched"
                      EndRun("restoredUntouched") /\ journal' = {}
                 ELSE pc' = "rb_start" /\ UNCHANGED <<journal, status, lastEnd, broken, lostWork>>
              /\ UNCHANGED <<checkout, tag, nm, bun, bunDir, office, shownNote, lostWork>>
         [] pc = "rb_start" ->
              StartSvc /\ pc' = "rb_ready"
              /\ UNCHANGED <<checkout, tag, nm, ui, bun, bunDir, journal, status, lastEnd, broken, lostWork>>
         [] pc = "rb_ready" ->
              /\ IF svcReady
                 THEN \* "rolled the code back to OLD and it is running"
                      /\ journal' = {}
                      /\ IF CopyThere THEN pc' = "rb_drop" /\ UNCHANGED <<status, lastEnd, broken>>
                                      ELSE EndRun("rolledBack")
                 ELSE EndRun("recoveryFailed") /\ UNCHANGED journal
              /\ UNCHANGED <<checkout, tag, nm, ui, bun, bunDir, office, shownNote, lostWork>>
         [] pc = "rb_drop" ->
              /\ copy' = "none" /\ EndRun("rolledBack")
              /\ UNCHANGED <<disk, svcOn, loaded, svcReady, stateV, mark, shownNote, journal, lostWork>>
    /\ UNCHANGED <<instRel, prevRel, depsSynced, updater, outcome, fw, proxy, arm,
                   oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind,
                   failPhase, iSnap, iMasked, iMsgs, sig, runs, faults, kills, terms,
                   reboots, runClean, newFailed, restoredFor, init0, wasWhole>>

\* repair_error: restore the provisional tag, then by phase: deps ->
\* on_error's deps arm; restart -> one more stop and start; readiness and
\* finalize -> die.
\* code: scripts/update.sh repair_error
RepairError ==
    /\ pc \in RepairErrorPcs
    /\ CASE pc = "re_tag" ->
              /\ tag' = hadTag
              /\ CASE ArmOf(REPAIR_ERROR_ARMS, failPhase) = "on_error" ->
                        pc' = "d_bun" /\ UNCHANGED <<status, lastEnd, broken>>
                   [] ArmOf(REPAIR_ERROR_ARMS, failPhase) = "svc start" ->
                        pc' = "re_stop" /\ UNCHANGED <<status, lastEnd, broken>>
                   \* The plain dies.
                   [] failPhase = "readiness" ->
                        \* "... did not answer within Ns; ... look at the service log, then run the update again"
                        EndRun("notReady")
                   [] OTHER -> EndRun("early")
              /\ UNCHANGED <<office, shownNote>>
         [] pc = "re_stop" ->
              StopSvc /\ pc' = "re_start" /\ UNCHANGED <<tag, status, lastEnd, broken>>
         [] pc = "re_start" ->
              /\ StartSvc
              /\ \/ svcReady' /\ EndRun("secondStart")
                 \/ ~svcReady' /\ EndRun("restartDown")
              /\ UNCHANGED tag
    /\ UNCHANGED <<checkout, nm, ui, bun, bunDir, records, outcome, fw, proxy, arm,
                   oldCommit, oldBun, inherited, hadTag, needDeps, needBun, noop, prevAtStart, rbKind,
                   failPhase, iSnap, iMasked, iMsgs, sig, runs, faults, kills, terms,
                   reboots, runClean, newFailed, restoredFor, init0, lostWork, wasWhole>>

\* A step fails: the ERR trap. In the installer, report_failure runs first.
\* code: scripts/update.sh on_error
Fault ==
    /\ pc \in FaultPcs /\ faults < MaxFaults
    /\ faults' = faults + 1 /\ runClean' = FALSE
    /\ IF pc \in InstallerPcs THEN ReportFailure ELSE UNCHANGED <<cActive, cEnabled, cMasked, pSnap>>
    \* A failed start or readiness check of the new release counts as one.
    /\ newFailed' = (newFailed \/ (pc \in {"ready", "r_ready", "start", "r_start"} /\ checkout = "New"))
    /\ GoHandler(pc)
    /\ UNCHANGED <<disk, office, records, outcome, shownNote, fw, arm, oldCommit, oldBun, inherited,
                   hadTag, needDeps, needBun, noop, prevAtStart, iSnap, iMasked, iMsgs, sig,
                   runs, kills, terms, reboots, restoredFor, init0, lostWork, wasWhole>>

\* A stop signal (systemctl stop of the unit, Ctrl-C, a clean reboot). The
\* unit's control group gets TERM: the installer child runs report_failure
\* (F4). on_signal runs the
\* recovery a failure in the same phase runs (ON_SIGNAL_RECOVERY); in a
\* recovery the updater ignores the signal (SIGNALS_IGNORED_IN_RECOVERY),
\* and in finalize it goes on (ON_SIGNAL_RETURN_PHASE). A child of a
\* recovery that a second signal kills fails its step: a Fault there.
\* code: scripts/update.sh on_signal
Term ==
    /\ pc # "idle" /\ terms < MaxTerms
    /\ terms' = terms + 1 /\ runClean' = FALSE
    /\ IF pc \in InstallerPcs
       THEN ReportFailure ELSE UNCHANGED <<cActive, cEnabled, cMasked, pSnap>>
    /\ IF pc \in HandlerPcs \/ pc = "d_bun" \/ PhaseOf(pc) = ON_SIGNAL_RETURN_PHASE
       THEN UNCHANGED <<pc, status, lastEnd, broken, rbKind, failPhase, sig>>
       ELSE sig' = TRUE /\ GoHandler(pc)
    /\ UNCHANGED <<disk, office, records, outcome, shownNote, fw, arm, oldCommit, oldBun, inherited,
                   hadTag, needDeps, needBun, noop, prevAtStart, iSnap, iMasked, iMsgs, runs,
                   faults, kills, reboots, newFailed, restoredFor, init0, lostWork, wasWhole>>

\* The boot: isomux starts from the disk (Restart=always, WantedBy
\* multi-user.target), caddy if enabled and not masked.
Boot ==
    /\ StartSvc
    /\ cActive' = (cEnabled /\ ~cMasked)

\* SIGKILL of the updater (the OOM killer, systemd's kill after the stop
\* timeout), with or without a power loss. systemd TERMs the rest of the
\* control group: the installer child dies too, and runs report_failure
\* (F4) unless the power is gone. status stays "running".
\* code: scripts/update.sh main
Kill ==
    /\ pc # "idle" /\ kills < MaxKills
    /\ kills' = kills + 1 /\ runClean' = FALSE
    /\ pc' = "idle" /\ lastEnd' = "kill" /\ broken' = TRUE
    /\ \/ \* the updater alone
          /\ IF pc \in InstallerPcs
             THEN ReportFailure ELSE UNCHANGED <<cActive, cEnabled, cMasked, pSnap>>
          /\ UNCHANGED <<office, shownNote>>
       \/ \* a power loss, then the boot
          /\ Boot /\ UNCHANGED <<cEnabled, cMasked, pSnap>>
    /\ UNCHANGED <<disk, records, status, outcome, fw, arm, oldCommit, oldBun, inherited, hadTag,
                   needDeps, needBun, noop, prevAtStart, rbKind, failPhase, iSnap, iMasked, iMsgs,
                   sig, runs, faults, terms, reboots, newFailed, restoredFor, init0, lostWork, wasWhole>>

\* A reboot while no updater runs (the boot after a clean reboot's TERM).
Reboot ==
    /\ Quiet /\ reboots < MaxReboots
    /\ reboots' = reboots + 1
    /\ Boot
    \* The final status speaks of the moment the run ended, not after a boot.
    /\ lastEnd' = "reboot"
    /\ UNCHANGED <<disk, records, status, outcome, ufwOn, rules, fwRecord, cEnabled,
                   cMasked, pSnap, proc, runs, faults, kills, terms, runClean,
                   newFailed, broken, restoredFor, init0, lostWork, wasWhole>>

\* Nothing runs and no budget is left: the model rests. A stuck updater is
\* a deadlock.
Rest == Quiet /\ UNCHANGED vars

Next ==
    \/ StartRun \/ Validate \/ Settle \/ Built \/ Fetch \/ TagRef \/ Journal \/ SyncBun
    \/ ISnap \/ IMask \/ IApt \/ IUnmask \/ IRestore \/ IBackfill \/ IFw \/ IRest \/ IOut
    \/ Checkout \/ Install \/ Build \/ Stop \/ FinishRestore \/ Start \/ Ready
    \/ Finalize \/ Done \/ RepairFinalize \/ DepsFail \/ Rollback \/ RepairError
    \/ Fault \/ Term \/ Kill \/ Reboot \/ Rest

Spec == Init /\ [][Next]_vars

(***************************************************************************)
(* Properties. A run "ended" when it reached a final status or a stop      *)
(* signal; a killed run did not. "broken" marks a box a kill or a failed   *)
(* recovery left behind: from there only a clean run is held to landing.   *)
(***************************************************************************)
Ended == Quiet /\ lastEnd = "end"
Sound == ~broken

\* The office runs the old release or the new one whole, and the disk holds
\* that same release (a reboot loads it; ui/dist is served live).
NoHalfState ==
    (Quiet /\ Sound /\ status # "recoveryFailed") =>
        /\ \E r \in Releases : DiskIs(r)
        /\ svcOn => loaded = DiskWorld

\* The office answers, or the status says it is down.
DownClaims == {"recoveryFailed", "notReady", "restartDown", "depsDown"}
OfficeUp == (Quiet /\ Sound) => (Up \/ status \in DownClaims)

\* The running release reads the state root.
StateReadable == (svcOn /\ loaded.code = "Old" /\ stateV = "New") => StateBackCompat
\* A run that says the office runs leaves no half restored state, and no copy
\* that a later run could put back.
StateWhole ==
    (Ended /\ status \in {"updated", "rolledBack"}) => (~mark /\ copy = "none")
\* A restore never replaces work done on an office that answered, when the run
\* began, on a whole release that the journal names. (Other work is kept in a
\* folder of its own.)
NoWorkLost == ~lostWork

\* On a box that ran the old release, a run in which the new release failed
\* to start ends on the old release, or says the recovery failed. (A run can
\* also go back to a new release that was already in use: Validate. On a box
\* an older updater moved, the new release is the one it ran: nothing older
\* is on the disk to go back to.)
FailedStartRestoresOld ==
    (Ended /\ newFailed /\ init0.shape = "fresh" /\ oldCommit = "Old") => (UpOn("Old") \/ status = "recoveryFailed")

\* The final message's claim holds.
ClaimHolds(c) ==
    CASE c \in {"updated", "repaired", "already"} -> UpOn("New")
      \* "rolled the code back to X": the release the run went back to.
      [] c = "rolledBack" -> UpOn(oldCommit)
      [] c = "restoredUntouched" -> DiskIs("Old") /\ (svcOn => loaded = DiskWorld)
      [] c = "depsUnchanged" -> Up /\ loaded.code = checkout
      [] c = "depsDown" -> ~Up
      [] c = "secondStart" -> Up
      [] OTHER -> TRUE
StatusTruthful == Ended => ClaimHolds(status)

\* An update opens only recorded rules and never turns ufw on.
FirewallOnlyRecorded ==
    /\ rules \subseteq init0.rules \cup RecRules(fwRecord)
    /\ ufwOn => init0.ufw
    /\ fwRecord \in {"none", "install", "backfill"}
FirewallRestored == ufwOn => RecRules(fwRecord) \subseteq rules

\* Caddy ends as the update found it, on a box no kill touched.
CaddyBack == cActive = init0.ca /\ cEnabled = init0.ca /\ ~cMasked
CaddyAsFound == (Ended /\ kills = 0) => CaddyBack

\* outcome.json, which the office reads at its next boot, names a rule a
\* sync for the release it runs restored.
OutcomeNote ==
    (Ended /\ UpOn("New") /\ restoredFor) =>
        (outcome.target = "New" /\ "restored" \in outcome.msgs)

\* A run with no fault, kill or stop signal in it lands: on the new release
\* with every record when it is good, else on the old one.
\* A clean run that ends with the new release whole on the disk and
\* running leaves its records naming it.
RecordsCatchUp ==
    (Ended /\ runClean /\ UpOn("New") /\ DiskIs("New")) => (instRel = "New" /\ updater = "New")

OkClaims == {"updated", "repaired", "already"}
Landed ==
    IF NewGood
    THEN /\ UpOn("New") /\ DiskIs("New") /\ loaded = DiskWorld /\ tag
         /\ instRel = "New" /\ depsSynced = "New" /\ updater = "New"
         /\ journal = {} /\ status \in OkClaims
         \* A run that took the running new release over (Settle) records no
         \* previous release: the old one could not use the state.
         /\ (init0.shape = "fresh" /\ (StateBackCompat \/ oldCommit = "Old")) =>
              (prevRel = "Old" /\ (NewPinsNewBun => "OldBun" \in bunDir))
         \* A tag-only repair or the already-on-target exit runs no sync.
         /\ needDeps => FirewallRestored
         /\ CaddyBack
    ELSE /\ UpOn("Old") /\ DiskIs("Old") /\ loaded = DiskWorld
         /\ status = "rolledBack" /\ FirewallRestored /\ CaddyBack
Converges == (Ended /\ runClean) => Landed

TypeOK ==
    /\ checkout \in {"Old", "New", "Mixed"} /\ tag \in BOOLEAN
    /\ nm \in {"Old", "New", "Dirty"} /\ ui \in Releases
    /\ bun \in {"OldBun", "NewBun"} /\ bunDir \subseteq {"OldBun", "NewBun"}
    /\ svcOn \in BOOLEAN /\ svcReady \in BOOLEAN /\ stateV \in Releases
    /\ pc \in {"idle", "validate", "fetch", "tagref", "journal", "bun", "r_bun",
               "j_built", "checkout1", "checkout2", "install1", "install2", "build1", "build2",
               "stop", "st_state", "settle", "start", "ready", "r_stop", "r_start", "r_ready", "d_bun",
               "fin_deps", "fin_inst", "fin_prev", "fin_prune", "fin_refresh",
               "fin_journal", "fin_copy", "fin_kept", "done", "r_fin_deps", "r_fin_inst", "r_fin_refresh",
               "r_done"} \cup InstallerPcs \cup HandlerPcs
=============================================================================
