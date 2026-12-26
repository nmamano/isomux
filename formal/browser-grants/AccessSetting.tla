---------------------------- MODULE AccessSetting ----------------------------
(***************************************************************************)
(* How a change of the Agents setting takes force in the extension, with a *)
(* save that can fail: the setting in memory, in chrome.storage.local, in  *)
(* chrome.storage.session and as the office has it. BrowserGrants.tla has  *)
(* a change as one step (SetAccess) and no save; this module has the save, *)
(* for one browser and one office. README.md, "The setting and its save".  *)
(*                                                                         *)
(* One action is one run of a handler up to its next await. What the       *)
(* extension sends on a live socket counts as received: BrowserGrants.tla  *)
(* has the message in flight.                                              *)
(***************************************************************************)
EXTENDS Naturals, Sequences, TLC

CONSTANTS
    Audiences,    \* the sets of other members' agents a setting can admit; {} is My agents
    MaxChanges,   \* changes of the setting in a run
    MaxRestarts,  \* restarts of the worker or of Chrome in a run
    MaxLoss,      \* connection losses in a run
    Bugs,         \* defects put back (README, "Mutants of AccessSetting")
    Witness       \* the step a witness run must reach

Bug(name) == name \in Bugs

\* A setting: whose agents it admits, and Open their own tabs. narrowerAccess
\* is the part that two settings both allow; Within is "allows no more than".
Settings == [aud : Audiences, tabs : BOOLEAN]
Default == [aud |-> {}, tabs |-> FALSE]
Narrower(a, b) == [aud |-> a.aud \cap b.aud, tabs |-> a.tabs /\ b.tabs]
Within(a, b) == a.aud \subseteq b.aud /\ (a.tabs => b.tabs)
\* An absent entry in session storage. A setting is never this record.
Absent == [none |-> TRUE]

VARIABLES
    force,      \* the setting in the worker's memory
    disk,       \* chrome.storage.local
    sess,       \* chrome.storage.session: a setting, or Absent
    conn,       \* the browser is connected to the office
    office,     \* the setting the office has from this connection
    tab,        \* an agent has a tab it opened: a live grant, or one that waits to resume
    writes,     \* saves that Chrome has not finished, in order: [id, next]; id 0: its worker is gone
    acks,       \* saves that ended, whose handler has not run: [id, next, ok]
    newest,     \* the last change this worker started
    \* Ghosts and bounds.
    asked,      \* the last setting asked for in this Chrome session
    okd,        \* the last change answered ok
    falseOk,    \* an ok for a setting not saved or not in force
    changes, restarts, losses,
    seen        \* the witness step, once it happened

vars == <<force, disk, sess, conn, office, tab, writes, acks, newest, asked,
          okd, falseOk, changes, restarts, losses, seen>>

Saw(names) == seen' = seen \cup (names \cap {Witness})

Init ==
    /\ force \in Settings /\ disk = force /\ sess = Absent
    /\ conn = TRUE /\ office = force /\ tab = FALSE
    /\ writes = <<>> /\ acks = <<>> /\ newest = 0
    /\ asked = force /\ okd = FALSE /\ falseOk = FALSE
    /\ changes = 0 /\ restarts = 0 /\ losses = 0 /\ seen = {}

\* applyAccess: memory, the message to the office and the end of the opened
\* tabs that the setting no longer covers, in one run.
Apply(s) ==
    /\ force' = s
    /\ office' = IF conn THEN s ELSE office
    /\ tab' = (tab /\ s.tabs)

\* copies: browser-extension/background.ts#setAccess
\* The member changes the setting, in the popup or with the Apply of an ask
\* (its `still` passed). What both settings allow takes force at once, then
\* the copy to session storage and the save are issued. Ends at the save's
\* await.
Change(next) ==
    /\ changes < MaxChanges
    /\ next # force
    /\ changes' = changes + 1
    /\ newest' = changes + 1
    /\ LET now == IF Bug("wideFirst") THEN next ELSE Narrower(force, next)
       IN /\ IF Bug("applyAfterSave")
             THEN force' = next /\ UNCHANGED <<office, tab>>
             ELSE Apply(now)
          /\ sess' = IF Bug("noSession") \/ Bug("sessionOnFailure") THEN sess ELSE now
    /\ writes' = Append(writes, [id |-> changes + 1, next |-> next])
    /\ asked' = next /\ okd' = FALSE
    /\ Saw({"change"})
    /\ UNCHANGED <<disk, conn, acks, falseOk, restarts, losses>>

\* Chrome ends the oldest save. ok = FALSE: the disk refuses it. A save whose
\* worker is gone still lands or fails; nobody hears of it.
SaveEnds(ok) ==
    /\ writes # <<>>
    /\ LET w == Head(writes)
       IN /\ disk' = IF ok THEN w.next ELSE disk
          /\ acks' = IF w.id = 0 THEN acks
                     ELSE Append(acks, [id |-> w.id, next |-> w.next, ok |-> ok])
          /\ Saw(IF w.id = 0 /\ ok THEN {"orphanLands"} ELSE {})
    /\ writes' = Tail(writes)
    /\ UNCHANGED <<force, sess, conn, office, tab, newest, asked, okd, falseOk,
                   changes, restarts, losses>>

\* copies: browser-extension/background.ts#setAccess
\* The rest of setAccess, after the save's await. A failed save leaves the
\* setting in force. A good one applies the wider part and takes the session
\* copy away in the same run, unless a later change started: that one decides.
AfterSave ==
    /\ acks # <<>>
    /\ LET a == Head(acks)
           overtaken == a.id # newest /\ ~Bug("noOvertaken")
           applies == a.ok /\ ~overtaken
           \* The answer to an ask's Apply.
           ok == \/ applies
                 \/ a.ok /\ Bug("overtakenOk")
                 \/ ~a.ok /\ Bug("okOnFailure")
       IN /\ IF applies THEN Apply(a.next) ELSE UNCHANGED <<force, office, tab>>
          /\ sess' = IF applies /\ ~Bug("sessionStays") THEN Absent
                     ELSE IF ~a.ok /\ Bug("sessionOnFailure") THEN force
                     ELSE sess
          /\ okd' = IF a.id = newest THEN ok ELSE okd
          /\ falseOk' = (falseOk \/ (ok /\ ~(a.ok /\ force' = a.next)))
          /\ Saw((IF overtaken /\ a.ok THEN {"overtaken"} ELSE {})
                 \cup (IF applies /\ force # a.next THEN {"widerApplies"} ELSE {})
                 \cup (IF a.ok THEN {}
                       ELSE IF force = a.next THEN {"narrowNotSaved"}
                       ELSE IF Within(force, a.next) /\ force # disk THEN {"mixedNotSaved"}
                       ELSE {"wideNotSaved"}))
    /\ acks' = Tail(acks)
    /\ UNCHANGED <<disk, conn, writes, newest, asked, changes, restarts, losses>>

\* An agent opens a tab (openTab); BrowserGrants.tla has its steps.
OpenTab ==
    /\ conn /\ force.tabs /\ ~tab
    /\ tab' = TRUE
    /\ UNCHANGED <<force, disk, sess, conn, office, writes, acks, newest, asked,
                   okd, falseOk, changes, restarts, losses, seen>>

Lose ==
    /\ conn /\ losses < MaxLoss
    /\ conn' = FALSE /\ losses' = losses + 1
    /\ UNCHANGED <<force, disk, sess, office, tab, writes, acks, newest, asked,
                   okd, falseOk, changes, restarts, seen>>

\* copies: browser-extension/background.ts#configure
\* ready: the extension sends the setting in force, then resumes the tab.
Connect ==
    /\ ~conn
    /\ conn' = TRUE /\ office' = force /\ tab' = (tab /\ force.tabs)
    /\ Saw(IF sess # Absent /\ writes = <<>> /\ acks = <<>> /\ force # disk
           THEN {"reconnectNotSaved"} ELSE {})
    /\ UNCHANGED <<force, disk, sess, writes, acks, newest, asked, okd, falseOk,
                   changes, restarts, losses>>

\* The worker's start reads both storages (settingLoaded).
Loaded(d, s) == IF s = Absent THEN d ELSE Narrower(d, s)

\* Chrome stops and starts the worker: memory and the handlers are gone, the
\* saves it issued still end, session storage stays.
WorkerRestart ==
    /\ restarts < MaxRestarts /\ restarts' = restarts + 1
    /\ force' = Loaded(disk, sess)
    /\ conn' = FALSE /\ acks' = <<>> /\ newest' = 0
    /\ writes' = [x \in 1..Len(writes) |-> [writes[x] EXCEPT !.id = 0]]
    /\ Saw(IF writes # <<>> THEN {"restartInSave"} ELSE {})
    /\ UNCHANGED <<disk, sess, office, tab, asked, okd, falseOk, changes, losses>>

\* Chrome restarts, or the extension reloads or updates: session storage is
\* gone, and the saves that did not end are lost. The saved setting comes
\* back; the popup said so when a save failed.
ChromeRestart ==
    /\ restarts < MaxRestarts /\ restarts' = restarts + 1
    /\ force' = disk /\ sess' = Absent /\ tab' = FALSE
    /\ conn' = FALSE /\ acks' = <<>> /\ writes' = <<>> /\ newest' = 0
    /\ asked' = IF okd THEN asked ELSE disk
    /\ Saw({"chromeRestart"})
    /\ UNCHANGED <<disk, office, okd, falseOk, changes, losses>>

Next ==
    \/ \E next \in Settings : Change(next)
    \/ \E ok \in BOOLEAN : SaveEnds(ok)
    \/ AfterSave \/ OpenTab \/ Lose \/ Connect
    \/ WorkerRestart \/ ChromeRestart

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
Agrees == /\ conn => office = force
          /\ tab => force.tabs

\* A connected office has the setting in force at every step, and no tab that
\* an agent opened outlives Open their own tabs.
OfficeAgrees == Agrees
\* The same once every save ended and its handler ran.
OfficeAgreesAtRest == writes = <<>> /\ acks = <<>> => Agrees
\* Within one Chrome session, the setting in force never allows more than the
\* last one asked for, whether or not its save works.
NarrowHolds == Within(force, asked)
\* The setting in force, and the one the office has, never allow a part that
\* the disk does not have.
NoUnsavedWide == Within(force, disk) /\ (conn => Within(office, disk))
\* After an ok, the setting asked for is saved and in force, also after a
\* restart.
SavedHolds == okd => disk = asked /\ force = asked
\* An ask's Apply gets an ok only for a setting that is saved and in force.
NoFalseOk == ~falseOk

WitnessNotReached == Witness \notin seen
===============================================================================
