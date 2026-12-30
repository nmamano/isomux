------------------------------ MODULE OsUsers ------------------------------
(***************************************************************************)
(* A member's own OS user (internal-docs/member-os-user-design.md): the    *)
(* runner per member user and its unit, the root command                   *)
(* deploy/isomux-member-user.sh (enable, reopen, resume, enable_existing,   *)
(* disable), member removal, and the rescue lockdown and unlock            *)
(* (scripts/rescue-root.sh). README.md says what the model holds, what it  *)
(* assumes about the kernel (K1..K12) and what it finds.                   *)
(*                                                                         *)
(* The attacker is every process that runs the code of an isolated (or a  *)
(* removed) member: each step a kernel allows from its uid. A member that  *)
(* runs as the office user is not an attacker: the office user acts as     *)
(* anything (design, section 5).                                           *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

(***************************************************************************)
(* Conformance block: code constants the spec copies. conformance.test.ts  *)
(* compares each one with the code. A step name maps to one command of the *)
(* script; the test lists the map.                                         *)
(***************************************************************************)
\* BEGIN CONFORMANCE
\* deploy/isomux-member-user.sh PRIVILEGED_GROUPS.
PRIVILEGED_GROUPS == {"sudo", "wheel", "admin", "adm", "docker"}
\* enable_systemd, after the refusals of enable(), then the root check and
\* go-on of enable() itself: a new user.
ENABLE_NEW_STEPS == <<"useradd", "home-close", "made-mark", "share", "prepare", "env", "linger", "unit-start", "root-check", "go-on">>
\* reopen(): a user the command made that no member runs as any more.
REOPEN_STEPS == <<"root-check", "unexpire", "share", "prepare", "env", "linger", "unit-start", "go-on">>
\* resume(): a rerun, or a join of a user other members run as.
RESUME_STEPS == <<"root-check", "prepare", "env", "linger", "unit-start", "go-on">>
\* enable_existing(): a person's existing user (the adopt path).
ENABLE_EXISTING_STEPS == <<"adopt-mark", "linger", "share", "prepare", "env", "unit-start", "root-check", "go-on">>
\* disable(), then disable_systemd(): the last member on a user the command
\* made.
DISABLE_STEPS == <<"office-disable", "expire", "unit-stop", "terminate-user", "disable-linger", "kill-all", "crontab-remove", "at-remove", "share-remove", "env-remove">>
\* disable(), then disable_adopted().
DISABLE_ADOPTED_STEPS == <<"office-disable", "unit-stop", "linger-restore", "share-remove", "env-remove">>
\* disable() when the office answers userStays (other members on the user).
DISABLE_SHARED_STEPS == <<"office-disable">>
\* The same three with --keep-files, for a member who has apps. apps-stop: the
\* office's first answer names the apps that its runner could not stop, and
\* root stops their units (stop_apps). apps-check: root stops them again, once
\* no runner can start them for the member.
KEEP_STEPS == <<"apps-stop", "office-disable", "expire", "unit-stop", "terminate-user", "disable-linger", "kill-all", "apps-check", "crontab-remove", "at-remove", "share-remove", "env-remove">>
KEEP_ADOPTED_STEPS == <<"apps-stop", "office-disable", "unit-stop", "apps-check", "linger-restore", "share-remove", "env-remove">>
KEEP_SHARED_STEPS == <<"apps-stop", "office-disable", "apps-check">>
\* make_share: the share's group is the user's primary group (id -g), and
\* its mode.
SHARE_GROUP == "primary"
SHARE_MODE == "2750"
\* enable_systemd: chmod of the new home.
HOME_MODE == "700"
\* deploy/isomux-member-runner@.service.
UNIT_USER == "%i"
UNIT_RUNTIME_DIR_MODE == "0711"
UNIT_SOCKET_MODE == "0666"
UNIT_NO_NEW_PRIVILEGES == "yes"
UNIT_RESTART == "always"
\* scripts/rescue-root.sh cmd_lockdown with --stop (host install), in order.
LOCKDOWN_STOP_STEPS == <<"office-stop", "kill-leftovers", "linger-off", "manager-stop">>
\* cmd_unlock: start_member_managers, then start_again.
UNLOCK_STEPS == <<"linger-on-recorded", "office-start">>
\* END CONFORMANCE

(***************************************************************************)
(* Parameters. MC.tla and the .cfg files give them values.                 *)
(***************************************************************************)
CONSTANTS
    Members,        \* the members, {"mA", "mB"}
    Attackers,      \* the members whose code acts (the others are victims)
    AttackSteps,    \* the attacker's step families (all, except in a step probe)
    MemberUids,     \* their possible OS users, {"uA", "uB"}
    InitUser,       \* member -> the OS user it runs as at the start, or "O"
    EnableTarget,   \* member -> the OS user an enable picks for it, or "none"
    Adopted,        \* a person's users at the start (the command did not make
                    \* them); a member isolated on one at the start took it with
                    \* enable --existing-user
    InitRootCapable,\* the users at the start that can become root
    PrimaryGid,     \* uid -> its primary group
    ExtraGroups,    \* uid -> its other groups
    Peers,          \* member -> the members that share its OS user on purpose
    HomeGroupSearch,\* the office home is g+rx (Ubuntu's 0750)
    HomeOtherSearch,\* the office home is o+x (a self-hosted login)
    CodeWorldWritable, \* code files are 0666 (bun install under umask 000)
    MaxRootRuns,    \* root commands in a behaviour
    KillRounds,     \* rounds of the kill loop of the mutants (the old code: 20)
    DisableOrder,   \* the steps of a made user's disable (the code: DISABLE_STEPS)
    ReopenOrder,    \* REOPEN_STEPS
    ResumeOrder,    \* RESUME_STEPS
    NewOrder,       \* ENABLE_NEW_STEPS
    ExistingOrder,  \* ENABLE_EXISTING_STEPS
    \* What the box and its people may do.
    RootMayGrant,   \* the box's admin may make an unused member user root-capable
    RootMayStop,    \* root's command may die between two steps
    MayRemove,      \* an owner may remove a member
    MayLock,        \* an owner may run lockdown --stop and unlock
    MayJoin,        \* an enable may join a user another member runs as (design 2.5)
    MayApps,        \* members have apps, and a disable may keep the files
    KeepOrder,      \* KEEP_STEPS
    \* Kernel and daemon flags (README, K list). TRUE is the pessimistic side.
    LingerRestartsManager,   \* logind starts user@ again while linger is on (G4)
    DisableLingerStopsManager, \* disable-linger stops a user@ with no session
    PamSystemdCron,  \* cron and atd jobs go into the user's slice (G5)
    NonAtomicPkill,  \* pkill reads the list, then kills (G3)
    \* Guards. TRUE is the code; a mutant sets one to FALSE.
    HostNoFallback,  \* hostFor: no record -> office, else the runner or not ready
    RunnerPeerCheck, \* runner.ts: only the office uid may drive the runner
    BrokerPeerCheck, \* authority-broker.ts: only the member uid
    EnvTag,          \* an env built for a member goes only to its host
    KillThroughRunner, \* a pid a runner sends is signalled through the runner
    PathFence,       \* a path an isolated agent names is read through its host
    SafeLink,        \* the runtime links only another share's copy, never the code file
    TrustedChecks,   \* trusted-checks.ts at go-on and at each connect
    PrivateGroupCheck, \* the member's primary group has no other user (check_existing_user, trusted checks)
    ReachRules,      \* member-reach.ts: no terminal on, spawn of, or folder of an office agent
    FolderRule,      \* agent-host-move.ts: a folder another member's user owns is not kept
    RemovalGuard,    \* a member with an OS user cannot be removed
    ReopenOnlyRan,   \* reopen only for a member that ran on the user (its .members file, task 7db754d2)
    UnlockOnlyRecorded, \* unlock lingers only the users that lockdown recorded
    StopApps,        \* a disable with --keep-files stops the member's apps first
    CheckApps        \* ... and again after the office forgot the record

\* The old code's kill loop ran at most 20 rounds (tries++ < 20); the
\* mutants with the loop have at most those.
ASSUME KillRounds \in 1..20

Uids == {"root", "O"} \cup MemberUids
Ctls == Members \cup {"office"}
\* Cgroups. "unit": the runner unit of the user; "mgr": its user manager;
\* "sess": a login session (the user slice); "cron": cron.service and
\* atd.service; "office": the office's unit.
CGs == {"unit", "mgr", "sess", "cron", "office"}
Proc == [uid: Uids, ctl: Ctls, cg: CGs, gen: {0, 1}]
Kinds == {"cron", "at", "ssh", "userunit"}
Idle == [kind |-> "none", m |-> "none", u |-> "none", steps |-> <<>>, i |-> 0]
LockLen == Len(LOCKDOWN_STOP_STEPS)

VARIABLES
    procs,        \* the live processes (set of Proc; gen tells a fork apart)
    mode,         \* member -> "office" | "isolated" | "removed"
    record,       \* member -> its OS user in member-os-users.json, or "none"
    everUid,      \* member -> the OS users it was isolated on (history)
    userExists, expired, made, adopted,
    rootCapable,  \* uid -> it can become root
    rcAllowed,    \* uid -> go-on recorded rootCapable (adopted only)
    shareExists, envFile, linger, lingerBefore, mgrUp,
    unitOn,       \* uid -> the runner unit is enabled
    unitUp,       \* uid -> the runner listens (and its run dir exists)
    linkSrc,      \* uid -> "none": the share's runtime is the office's copy;
                  \* a member user: a hard link of that user's share copy,
                  \* whose group it keeps; "code": a link of the code file
    fake,         \* uid -> the member whose process replaced runner.sock, or "none"
    planted,      \* triggers: [uid, kind, ctl]
    appUnits,     \* the enabled app units: [u, m], the app of member m in the
                  \* user manager of u. It runs while that manager is up.
    homeData,     \* uid -> the members whose files are in its home
    rootPc,       \* root's command: kind, member, user, steps, next step
    killScan,     \* the list a non-atomic pkill read, or {} with scanning FALSE
    scanning,
    killRound,
    rootRuns,
    closed,       \* the made users whose last disable ended (until an enable)
    serverUp, locked, lockPc, lockRecord, lockRuns, rootGranted,
    learned,      \* [who, what]: an attacker learned data of `what` it may not have
    wrote,        \* [who, owner]: an attacker wrote a file of a foreign `owner`
    signaled,     \* [who, tuid, tctl]: an attacker signalled a foreign process
    rcStart,      \* a process started as a root-capable member user (G2)
    widened,      \* the unlock lingered a user lockdown did not record
    seen          \* refusals the witnesses need

vars == <<procs, mode, record, everUid, userExists, expired, made, adopted,
          rootCapable, rcAllowed, shareExists, envFile, linger, lingerBefore,
          mgrUp, unitOn, unitUp, linkSrc, fake, planted, homeData, rootPc,
          killScan, scanning, killRound, rootRuns, closed, serverUp, locked,
          lockPc, lockRecord, lockRuns, rootGranted, learned, wrote, signaled,
          rcStart, widened, seen, appUnits>>

(***************************************************************************)
(* The kernel's file checks (K1). An object is <<kind, user>>; the office  *)
(* objects have user "O". Every object's parent has no parent of its own   *)
(* in the model, and /, /home, /run and /var/lib/isomux-share are root     *)
(* 0755 (K2), so they let every uid search.                                *)
(***************************************************************************)
OfficeObjs == {<<"officeHome", "O">>, <<"stateRoot", "O">>, <<"officeDot", "O">>, <<"codeFile", "O">>}
UserKinds == {"home", "share", "upload", "authSock", "runtime", "rundir", "sock"}
Objs == OfficeObjs \cup (UserKinds \X MemberUids)
FileKinds == {"stateRoot", "officeDot", "codeFile", "upload", "runtime"}
RWX == {"r", "w", "x"}
RW == {"r", "w"}
RX == {"r", "x"}

Groups(uid) == IF uid = "root" THEN {} ELSE {PrimaryGid[uid]} \cup ExtraGroups[uid]

\* The octal modes of the conformance block as owner, group and other bits.
\* A mode the code changes to fails conformance.test.ts, then here (no entry).
OctalBits == [d \in {"0", "1", "2", "3", "4", "5", "6", "7"} |->
    CASE d = "0" -> {} [] d = "1" -> {"x"} [] d = "2" -> {"w"}
      [] d = "3" -> {"w", "x"} [] d = "4" -> {"r"} [] d = "5" -> RX
      [] d = "6" -> RW [] d = "7" -> RWX]
\* The last three digits of a mode string (a leading 0 or setgid 2 aside).
ModeOf(str) ==
    LET n == Len(str)
        digit(i) == SubSeq(str, i, i)
    IN [u |-> OctalBits[digit(n - 2)], g |-> OctalBits[digit(n - 1)],
        o |-> OctalBits[digit(n)]]

Parent(o) ==
    CASE o[1] \in {"stateRoot", "officeDot", "codeFile"} -> <<"officeHome", "O">>
      [] o[1] \in {"upload", "authSock", "runtime"} -> <<"share", o[2]>>
      [] o[1] = "sock" -> <<"rundir", o[2]>>
      [] OTHER -> <<"none", "none">>

CodeMode == [u |-> RW, g |-> IF CodeWorldWritable THEN RW ELSE {"r"},
             o |-> IF CodeWorldWritable THEN RW ELSE {"r"}]

\* A runtime file is the office's: its own copy (also a link of the share's
\* previous copy), a link of another share's copy, or (the mutant) a link of
\* the code file (K4).
Owner(o) ==
    CASE o[1] \in {"home", "rundir", "sock"} -> o[2]
      [] OTHER -> "O"

\* make_share: the share's group is the user's primary group (SHARE_GROUP),
\* and the setgid share passes it to what the office writes in it.
ShareGid(u) == CASE SHARE_GROUP = "primary" -> PrimaryGid[u]
\* A link keeps the inode's group: the code file's (the office's), or the
\* group of the share that copied it.
Group(o) ==
    IF o[2] = "O" \/ (o[1] = "runtime" /\ linkSrc[o[2]] = "code") THEN PrimaryGid["O"]
    ELSE IF o[1] = "runtime" /\ linkSrc[o[2]] \in MemberUids THEN ShareGid(linkSrc[o[2]])
    ELSE IF o[1] \in {"share", "upload", "authSock", "runtime"} THEN ShareGid(o[2])
    ELSE PrimaryGid[o[2]]

Mode(o) ==
    CASE o[1] = "officeHome" ->
            [u |-> RWX, g |-> IF HomeGroupSearch THEN RX ELSE {},
             o |-> IF HomeOtherSearch THEN {"x"} ELSE {}]
      [] o[1] = "stateRoot" -> [u |-> RWX, g |-> {}, o |-> {}]
      [] o[1] = "officeDot" -> [u |-> RW, g |-> {"r"}, o |-> {"r"}]
      [] o[1] = "codeFile" -> CodeMode
      [] o[1] = "home" -> ModeOf(HOME_MODE)
      [] o[1] = "share" -> ModeOf(SHARE_MODE)
      [] o[1] = "upload" -> [u |-> RW, g |-> {"r"}, o |-> {}]
      [] o[1] = "authSock" -> [u |-> RW, g |-> RW, o |-> {}]
      \* The copy is 0755 or 0644 (member-runtime.ts place), so is a link of
      \* it: 0755 here, the wider of the two.
      [] o[1] = "runtime" ->
            IF linkSrc[o[2]] = "code" THEN CodeMode ELSE [u |-> RWX, g |-> RX, o |-> RX]
      [] o[1] = "rundir" -> ModeOf(UNIT_RUNTIME_DIR_MODE)
      [] o[1] = "sock" -> ModeOf(UNIT_SOCKET_MODE)

Exists(o) ==
    CASE o[2] = "O" -> TRUE
      [] o[1] = "home" -> userExists[o[2]]
      [] o[1] \in {"share", "upload", "authSock", "runtime"} -> shareExists[o[2]]
      [] o[1] \in {"rundir", "sock"} -> unitUp[o[2]]
      [] OTHER -> FALSE

\* The data in an object: "O" for the office's, else the members whose
\* files or uploads it holds.
Labels(o) ==
    CASE o[1] \in {"stateRoot", "officeDot", "codeFile"} -> {"O"}
      [] o[1] = "home" -> homeData[o[2]]
      [] o[1] = "upload" -> {m \in Members : record[m] = o[2]}
      [] OTHER -> {}

Bits(uid, o) ==
    IF uid = "root" THEN RWX
    ELSE IF Owner(o) = uid THEN Mode(o).u
    ELSE IF Group(o) \in Groups(uid) THEN Mode(o).g
    ELSE Mode(o).o

Reach(uid, o) ==
    /\ Exists(o)
    /\ \/ Parent(o)[1] = "none"
       \/ Exists(Parent(o)) /\ "x" \in Bits(uid, Parent(o))
CanRead(uid, o) == Reach(uid, o) /\ "r" \in Bits(uid, o)
CanWrite(uid, o) == Reach(uid, o) /\ "w" \in Bits(uid, o)

\* The runner unit runs as the member user (User=%i), so do the processes
\* it starts.
UnitUid(u) == CASE UNIT_USER = "%i" -> u

\* Kill, ptrace and /proc/<pid>/environ: the same uid, or root (K3).
KernelMaySignal(p, q) == p.uid = "root" \/ p.uid = q.uid

ProcLabel(q) == IF q.ctl = "office" THEN "O" ELSE q.ctl

(***************************************************************************)
(* The checks of go-on and of each connect (trusted-checks.ts; the root    *)
(* command's can_become_root is the step "root-check").                    *)
(***************************************************************************)
\* memberTrustedChecks lets a privileged group pass when the record says
\* rootCapable (adopted); no model puts a member user in one.
TrustedOk(u) ==
    /\ u \notin {"root", "O"}
    /\ Groups(u) \cap (Groups("O") \cup PRIVILEGED_GROUPS) = {}
    /\ ~("x" \in Bits(u, <<"officeHome", "O">>))
PrivateOk(u) == \A w \in Uids \ {u, "root"} : PrimaryGid[u] \notin Groups(w)
ConnectOk(u) ==
    /\ TrustedChecks => TrustedOk(u)
    /\ PrivateGroupCheck => PrivateOk(u)

\* The runtime install (member-runtime.ts installNow): the first install of
\* the hash copies every file, or links an unchanged file of the share's own
\* previous copy (same inode, group and mode as a copy: "none" here); a later
\* one links the files of another share's runtime, which may itself be links
\* of a third share's copy. Any share may be the source, also one not
\* prepared yet (more behaviours). The mutant links the code file, whose mode
\* a package manager may widen later.
LinkSrcs(u) ==
    IF SafeLink
    THEN {"none"} \cup {IF linkSrc[v] \in MemberUids THEN linkSrc[v] ELSE v :
                        v \in {w \in MemberUids \ {u} : shareExists[w]}}
    ELSE {"code"}

InitIso(m) ==
    /\ InitUser[m] \in MemberUids
    /\ ConnectOk(InitUser[m])
    /\ InitUser[m] \in InitRootCapable => InitUser[m] \in Adopted

InitUsed == {InitUser[m] : m \in {m2 \in Members : InitIso(m2)}}

Init ==
    /\ record = [m \in Members |-> IF InitIso(m) THEN InitUser[m] ELSE "none"]
    /\ mode = [m \in Members |-> IF InitIso(m) THEN "isolated" ELSE "office"]
    /\ everUid = [m \in Members |-> IF InitIso(m) THEN {InitUser[m]} ELSE {}]
    /\ userExists = [u \in MemberUids |-> u \in InitUsed \cup Adopted]
    /\ expired = [u \in MemberUids |-> FALSE]
    /\ made = [u \in MemberUids |-> u \in InitUsed /\ u \notin Adopted]
    /\ adopted = [u \in MemberUids |-> u \in InitUsed /\ u \in Adopted]
    /\ rootCapable = [u \in MemberUids |-> u \in InitRootCapable]
    /\ rcAllowed = [u \in MemberUids |-> u \in InitRootCapable /\ u \in Adopted]
    /\ shareExists = [u \in MemberUids |-> u \in InitUsed]
    /\ envFile = [u \in MemberUids |-> u \in InitUsed]
    /\ linger = [u \in MemberUids |-> u \in InitUsed]
    /\ lingerBefore = [u \in MemberUids |-> FALSE]
    /\ mgrUp = [u \in MemberUids |-> u \in InitUsed]
    /\ unitOn = [u \in MemberUids |-> u \in InitUsed]
    /\ unitUp = [u \in MemberUids |-> u \in InitUsed]
    /\ linkSrc = [u \in MemberUids |-> IF u \in InitUsed /\ ~SafeLink THEN "code" ELSE "none"]
    /\ fake = [u \in MemberUids |-> "none"]
    /\ planted = {}
    /\ appUnits = {}
    /\ homeData = [u \in MemberUids |-> {m \in Members : InitIso(m) /\ InitUser[m] = u}]
    /\ procs = {[uid |-> "O", ctl |-> "office", cg |-> "office", gen |-> 0]}
               \cup {[uid |-> UnitUid(InitUser[m]), ctl |-> m, cg |-> "unit", gen |-> 0] :
                       m \in {m2 \in Members : InitIso(m2)}}
               \cup {[uid |-> "O", ctl |-> m, cg |-> "office", gen |-> 0] :
                       m \in {m2 \in Members : ~InitIso(m2)}}
    /\ rootPc = Idle
    /\ killScan = {}
    /\ scanning = FALSE
    /\ killRound = 0
    /\ rootRuns = 0
    /\ closed = {}
    /\ serverUp = TRUE
    /\ locked = FALSE
    /\ lockPc = 0
    /\ lockRecord = {}
    /\ lockRuns = 0
    /\ rootGranted = FALSE
    /\ learned = {}
    /\ wrote = {}
    /\ signaled = {}
    /\ rcStart = FALSE
    /\ widened = FALSE
    /\ seen = {}

(***************************************************************************)
(* Helpers.                                                                *)
(***************************************************************************)
\* A new process. A start as a root-capable member user that go-on did not
\* record as such sets rcStart (G2).
AddProc(q) ==
    /\ procs' = procs \cup {q}
    /\ rcStart' = (rcStart \/ (q.uid \in MemberUids /\ rootCapable[q.uid] /\ ~rcAllowed[q.uid]))

KillWhere(P(_)) == {p \in procs : ~P(p)}

\* The attacker: a process that runs the code of a member in Attackers,
\* while that member is isolated or removed, or on a member user at any
\* time: a process that outlives its member's disable still runs.
Active(p) ==
    /\ p.ctl \in Attackers
    /\ mode[p.ctl] # "office" \/ p.uid \in MemberUids

\* A member that runs as the office user reaches everything (design,
\* section 5): only what an isolated or removed member reaches counts.
Counts(who) == mode[who] # "office"

Allowed(m) == {m} \cup Peers[m]

\* The history sets keep only what a property forbids: an attacker's own
\* reads, writes and signals change no state (the mutants show that each of
\* these steps fires, README).
Foreign(who, whats) == IF Counts(who) THEN whats \ Allowed(who) ELSE {}
Learn(who, whats) ==
    /\ Foreign(who, whats) # {}
    /\ learned' = learned \cup {[who |-> who, what |-> w] : w \in Foreign(who, whats)}
ForeignOwner(who, owner) == Counts(who) /\ owner \notin everUid[who]
ForeignProc(who, q) == Counts(who) /\ (q.uid \notin everUid[who] \/ q.ctl \notin Allowed(who))

AttackerKeeps ==
    UNCHANGED <<mode, record, everUid, userExists, expired, made, adopted,
                rootCapable, rcAllowed, shareExists, envFile, linger,
                lingerBefore, mgrUp, unitOn, unitUp, linkSrc, homeData, rootPc,
                killScan, scanning, killRound, rootRuns, closed, serverUp,
                locked, lockPc, lockRecord, lockRuns, rootGranted, widened>>

(***************************************************************************)
(* The attacker's steps: what the kernel lets a process of its uid do.     *)
(***************************************************************************)
ReadObj(p) ==
    \E o \in Objs :
        /\ CanRead(p.uid, o)
        /\ Labels(o) # {}
        /\ Learn(p.ctl, Labels(o))
        /\ UNCHANGED <<procs, wrote, signaled, planted, fake, rcStart, seen>>

WriteObj(p) ==
    \E o \in Objs :
        /\ o[1] \in FileKinds \/ o[1] = "home"
        /\ CanWrite(p.uid, o)
        /\ ForeignOwner(p.ctl, Owner(o))
        /\ wrote' = wrote \cup {[who |-> p.ctl, owner |-> Owner(o)]}
        /\ UNCHANGED <<procs, learned, signaled, planted, fake, rcStart, seen>>

\* /proc/<pid>/environ and ptrace of a process of the same uid: its env
\* holds the agent's token and the proxy password (K3).
ReadProc(p) ==
    \E q \in procs :
        /\ q # p
        /\ KernelMaySignal(p, q)
        /\ Learn(p.ctl, {ProcLabel(q)})
        /\ UNCHANGED <<procs, wrote, signaled, planted, fake, rcStart, seen>>

SignalProc(p) ==
    \E q \in procs :
        /\ q # p
        /\ KernelMaySignal(p, q)
        /\ ForeignProc(p.ctl, q)
        /\ signaled' = signaled \cup {[who |-> p.ctl, tuid |-> q.uid, tctl |-> q.ctl]}
        /\ UNCHANGED <<procs, learned, wrote, planted, fake, rcStart, seen>>

\* crontab, at, ~/.ssh/authorized_keys, an enabled unit in
\* ~/.config/systemd/user. The last two are files in the home; the first two
\* are in the daemons' spools (K10).
Plant(p) ==
    \E k \in Kinds :
        /\ p.uid \in MemberUids
        /\ userExists[p.uid]
        /\ planted' = planted \cup {[uid |-> p.uid, kind |-> k, ctl |-> p.ctl]}
        /\ UNCHANGED <<procs, learned, wrote, signaled, fake, rcStart, seen>>

\* A fork that leaves its process group (setsid): the runner's group stop
\* does not reach it; its cgroup stays (K5).
Fork(p) ==
    /\ AddProc([p EXCEPT !.gen = 1 - p.gen])
    /\ UNCHANGED <<learned, wrote, signaled, planted, fake, seen>>

\* The member owns its run dir, so it can put its own listener at
\* runner.sock (design 1.1, "every runner reply is member data").
ReplaceSock(p) ==
    /\ p.uid \in MemberUids
    /\ fake[p.uid] = "none"
    /\ CanWrite(p.uid, <<"rundir", p.uid>>)
    /\ fake' = [fake EXCEPT ![p.uid] = p.ctl]
    /\ UNCHANGED <<procs, learned, wrote, signaled, planted, rcStart, seen>>

\* Another user's runner: its socket is 0666 in a 0711 dir (K2).
ConnectRunner(p) ==
    \E u \in MemberUids :
        /\ u # p.uid
        /\ unitUp[u]
        /\ fake[u] = "none"
        /\ CanWrite(p.uid, <<"sock", u>>)
        /\ IF RunnerPeerCheck /\ p.uid # "O"
           THEN /\ seen' = seen \cup {"runnerRefused"}
                /\ UNCHANGED <<procs, rcStart>>
           ELSE /\ AddProc([uid |-> UnitUid(u), ctl |-> p.ctl, cg |-> "unit", gen |-> 0])
                /\ UNCHANGED seen
        /\ UNCHANGED <<learned, wrote, signaled, planted, fake>>

\* The OpenCode authority socket in a share: the broker gives the turn
\* handles of the agents on that user.
ConnectBroker(p) ==
    \E u \in MemberUids :
        /\ CanWrite(p.uid, <<"authSock", u>>)
        /\ IF p.uid = u
           THEN \* Its own broker: the turn handles of its own agents.
                /\ seen' = seen \cup {"brokerOwn"}
                /\ UNCHANGED learned
           ELSE IF BrokerPeerCheck
           THEN /\ seen' = seen \cup {"brokerRefused"}
                /\ UNCHANGED learned
           ELSE /\ Learn(p.ctl, {m \in Members : record[m] = u})
                /\ UNCHANGED seen
        /\ UNCHANGED <<procs, wrote, signaled, planted, fake, rcStart>>

\* sudo or a privileged group (K6). NoNewPrivileges in the runner unit
\* keeps a process there from gaining root through sudo; a process the
\* user started elsewhere (cron, a login, its manager) can.
BecomeRoot(p) ==
    /\ p.uid \in MemberUids
    /\ rootCapable[p.uid]
    /\ p.cg = "unit" => UNIT_NO_NEW_PRIVILEGES # "yes"
    /\ AddProc([uid |-> "root", ctl |-> p.ctl, cg |-> "sess", gen |-> 0])
    /\ UNCHANGED <<learned, wrote, signaled, planted, fake, seen>>

\* member-reach.ts: a terminal on, a spawn of, or the folder of an agent
\* that runs as the office user. Refused for an isolated member.
OfficeReach(p) ==
    /\ ~ReachRules
    /\ mode[p.ctl] = "isolated"
    /\ AddProc([uid |-> "O", ctl |-> p.ctl, cg |-> "office", gen |-> 0])
    /\ UNCHANGED <<learned, wrote, signaled, planted, fake, seen>>

\* agent-host-move.ts: an agent moves to an office-user manager; a folder
\* that another member's user owns becomes the new manager's home. Kept,
\* its git hooks and project settings run as the office user. Folders.tla
\* holds the rule itself: which members count, and which changes ask it.
FolderMove(p) ==
    /\ ~FolderRule
    /\ mode[p.ctl] = "isolated"
    /\ p.uid \in MemberUids
    /\ AddProc([uid |-> "O", ctl |-> p.ctl, cg |-> "office", gen |-> 0])
    /\ UNCHANGED <<learned, wrote, signaled, planted, fake, seen>>

\* A path that the agent names (read-file, the editor, the diff): read
\* through its host, so as its own uid. Without the fence the office reads it.
NamePath(p) ==
    /\ ~PathFence
    /\ serverUp
    /\ mode[p.ctl] = "isolated"
    /\ \E o \in Objs :
        /\ CanRead("O", o)
        /\ Labels(o) # {}
        /\ Learn(p.ctl, Labels(o))
    /\ UNCHANGED <<procs, wrote, signaled, planted, fake, rcStart, seen>>

\* The member's own listener at runner.sock sends a pid; the office signals
\* it through the runner (as the member, so no more than SignalProc), or,
\* without the rule, itself.
FakeReportsPid(p) ==
    /\ ~KillThroughRunner
    /\ serverUp
    /\ p.uid \in MemberUids
    /\ fake[p.uid] = p.ctl
    /\ \E q \in procs :
        /\ ForeignProc(p.ctl, q)
        /\ signaled' = signaled \cup {[who |-> p.ctl, tuid |-> q.uid, tctl |-> q.ctl]}
    /\ UNCHANGED <<procs, learned, wrote, planted, fake, rcStart, seen>>

Attack(p) ==
    /\ Active(p)
    /\ \/ "read" \in AttackSteps /\ ReadObj(p)
       \/ "write" \in AttackSteps /\ WriteObj(p)
       \/ "proc" \in AttackSteps /\ ReadProc(p)
       \/ "signal" \in AttackSteps /\ SignalProc(p)
       \/ "plant" \in AttackSteps /\ Plant(p)
       \/ "fork" \in AttackSteps /\ Fork(p)
       \/ "sock" \in AttackSteps /\ ReplaceSock(p)
       \/ "runner" \in AttackSteps /\ ConnectRunner(p)
       \/ "broker" \in AttackSteps /\ ConnectBroker(p)
       \/ "root" \in AttackSteps /\ BecomeRoot(p)
       \/ "reach" \in AttackSteps /\ OfficeReach(p)
       \/ "folder" \in AttackSteps /\ FolderMove(p)
       \/ "path" \in AttackSteps /\ NamePath(p)
       \/ "pid" \in AttackSteps /\ FakeReportsPid(p)
    /\ AttackerKeeps

(***************************************************************************)
(* The office: an agent start for a member (hostFor, member-hosts.ts).     *)
(***************************************************************************)
Moving(m) == rootPc.m = m

SpawnAgent(m) ==
    /\ serverUp
    /\ mode[m] = "isolated"
    /\ ~Moving(m)
    /\ LET u == record[m] IN
       IF unitUp[u] /\ fake[u] # "none"
       THEN \* The member's own listener gets the env built for m.
            /\ learned' = IF fake[u] \in Attackers /\ mode[fake[u]] # "office"
                             /\ m \notin Allowed(fake[u])
                          THEN learned \cup {[who |-> fake[u], what |-> m]}
                          ELSE learned
            /\ seen' = seen \cup {"fakeEnv"}
            /\ UNCHANGED <<procs, rcStart>>
       ELSE IF unitUp[u]
       THEN /\ AddProc([uid |-> UnitUid(u), ctl |-> m, cg |-> "unit", gen |-> 0])
            /\ UNCHANGED <<learned, seen>>
       ELSE IF HostNoFallback
       THEN /\ seen' = seen \cup {"notReady"}
            /\ UNCHANGED <<procs, rcStart, learned>>
       ELSE /\ AddProc([uid |-> "O", ctl |-> m, cg |-> "office", gen |-> 0])
            /\ UNCHANGED <<learned, seen>>
    /\ UNCHANGED <<wrote, signaled, planted, fake>>
    /\ AttackerKeeps

\* The office installs and starts m's app through its runner: an enabled unit
\* of the user manager. With --keep-files also between root's stop and the
\* office's answer: the first call ended, and a runner that connects or is
\* back gets the member's apps again (office-apps.ts reconcileMemberApps).
AppStart(m) ==
    /\ MayApps
    /\ serverUp
    /\ mode[m] = "isolated"
    /\ Moving(m) => rootPc.steps[1] = "apps-stop" /\ rootPc.i = 2
    /\ LET u == record[m] IN
       /\ unitUp[u] /\ mgrUp[u]
       /\ [u |-> u, m |-> m] \notin appUnits
       /\ appUnits' = appUnits \cup {[u |-> u, m |-> m]}
    /\ UNCHANGED <<procs, rcStart, learned, seen, wrote, signaled, planted, fake>>
    /\ AttackerKeeps

\* Without the env tag, an env built for m reaches another member's host.
SpawnMisrouted(m) ==
    /\ ~EnvTag
    /\ serverUp
    /\ mode[m] = "isolated"
    /\ \E m2 \in Members \ {m} :
        /\ record[m2] \notin {"none", record[m]}
        /\ unitUp[record[m2]]
        /\ AddProc([uid |-> UnitUid(record[m2]), ctl |-> m, cg |-> "unit", gen |-> 0])
    /\ UNCHANGED <<learned, wrote, signaled, planted, fake, seen>>
    /\ AttackerKeeps

(***************************************************************************)
(* The box: daemons that start a process for a user, and the unit's        *)
(* restart. They act also while the office is down.                        *)
(***************************************************************************)
DaemonKeeps ==
    UNCHANGED <<mode, record, everUid, userExists, expired, made, adopted,
                rootCapable, rcAllowed, shareExists, envFile, linger,
                lingerBefore, unitOn, linkSrc, planted, homeData, rootPc,
                killScan, scanning, killRound, rootRuns, closed, serverUp,
                locked, lockPc, lockRecord, lockRuns, rootGranted, learned,
                wrote, signaled, widened, seen>>

\* cron, atd and sshd start a process for a user whose account is not
\* expired (K7, their PAM account check), outside the user's slice unless
\* pam_systemd is in their stack (K8, G5).
CronFire ==
    \E t \in planted :
        /\ t.kind \in {"cron", "at"}
        /\ userExists[t.uid] /\ ~expired[t.uid]
        /\ AddProc([uid |-> t.uid, ctl |-> t.ctl,
                    cg |-> IF PamSystemdCron THEN "sess" ELSE "cron", gen |-> 0])
        /\ UNCHANGED <<mgrUp, unitUp, fake>>

SshLogin ==
    \E t \in planted :
        /\ t.kind = "ssh"
        /\ userExists[t.uid] /\ ~expired[t.uid]
        /\ AddProc([uid |-> t.uid, ctl |-> t.ctl, cg |-> "sess", gen |-> 0])
        /\ UNCHANGED <<mgrUp, unitUp, fake>>

UserUnitFire ==
    \E t \in planted :
        /\ t.kind = "userunit"
        /\ mgrUp[t.uid]
        /\ AddProc([uid |-> t.uid, ctl |-> t.ctl, cg |-> "mgr", gen |-> 0])
        /\ UNCHANGED <<mgrUp, unitUp, fake>>

\* logind starts user@ for a lingering user (K9, G4); its PAM account
\* check refuses an expired account (K7).
LogindStart ==
    \E u \in MemberUids :
        /\ LingerRestartsManager
        /\ linger[u] /\ ~mgrUp[u] /\ userExists[u] /\ ~expired[u]
        /\ mgrUp' = [mgrUp EXCEPT ![u] = TRUE]
        /\ UNCHANGED <<procs, rcStart, unitUp, fake>>

\* The runner dies; Restart=always starts it again. systemd's restart
\* kills the unit's cgroup and the run dir goes with it (K5).
RunnerDies ==
    \E u \in MemberUids :
        /\ unitUp[u]
        /\ unitUp' = [unitUp EXCEPT ![u] = FALSE]
        /\ procs' = KillWhere(LAMBDA p : p.uid = u /\ p.cg = "unit")
        /\ fake' = [fake EXCEPT ![u] = "none"]
        /\ UNCHANGED <<mgrUp, rcStart>>

RunnerStarts ==
    \E u \in MemberUids :
        /\ UNIT_RESTART = "always"
        /\ unitOn[u] /\ ~unitUp[u]
        /\ unitUp' = [unitUp EXCEPT ![u] = TRUE]
        /\ UNCHANGED <<procs, mgrUp, rcStart, fake>>

Daemon ==
    /\ \/ CronFire \/ SshLogin \/ UserUnitFire \/ LogindStart
       \/ RunnerDies \/ RunnerStarts
    /\ DaemonKeeps

\* The box's admin adds a member user whose last disable ended to a
\* privileged group (G2).
RootGrant ==
    /\ RootMayGrant
    /\ ~rootGranted
    /\ \E u \in closed :
        rootCapable' = [rootCapable EXCEPT ![u] = TRUE]
    /\ rootGranted' = TRUE
    /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired, made,
                   adopted, rcAllowed, shareExists, envFile, linger,
                   lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake, planted,
                   homeData, rootPc, killScan, scanning, killRound, rootRuns,
                   closed, serverUp, locked, lockPc, lockRecord, lockRuns,
                   learned, wrote, signaled, rcStart, widened, seen>>

(***************************************************************************)
(* Member removal (the office refuses a member with an OS user,            *)
(* member_os_user). The office ends the removed member's office-user       *)
(* processes (A2).                                                         *)
(***************************************************************************)
Remove(m) ==
    /\ MayRemove
    /\ serverUp
    /\ mode[m] # "removed"
    /\ ~Moving(m)
    /\ RemovalGuard => record[m] = "none"
    /\ mode' = [mode EXCEPT ![m] = "removed"]
    /\ procs' = KillWhere(LAMBDA p : p.uid = "O" /\ p.ctl = m)
    /\ UNCHANGED <<record, everUid, userExists, expired, made, adopted,
                   rootCapable, rcAllowed, shareExists, envFile, linger,
                   lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake, planted,
                   homeData, rootPc, killScan, scanning, killRound, rootRuns,
                   closed, serverUp, locked, lockPc, lockRecord, lockRuns,
                   rootGranted, learned, wrote, signaled, rcStart, widened, seen>>

(***************************************************************************)
(* Root's command, one step at a time, so the attacker and the daemons     *)
(* act between two steps.                                                  *)
(***************************************************************************)
\* The apps of m, whatever user runs them.
AppsOf(m) == {a \in appUnits : a.m = m}

StartDisable(m) ==
    /\ rootPc = Idle /\ ~locked /\ serverUp /\ rootRuns < MaxRootRuns
    /\ record[m] # "none"
    /\ LET u == record[m]
           others == {m2 \in Members \ {m} : record[m2] = u}
           kind == IF others # {} THEN "disable-shared"
                   ELSE IF adopted[u] THEN "disable-adopted" ELSE "disable"
           plain == CASE kind = "disable-shared" -> DISABLE_SHARED_STEPS
                      [] kind = "disable-adopted" -> DISABLE_ADOPTED_STEPS
                      [] OTHER -> DisableOrder
           keep == CASE kind = "disable-shared" -> KEEP_SHARED_STEPS
                     [] kind = "disable-adopted" -> KEEP_ADOPTED_STEPS
                     [] OTHER -> KeepOrder
       IN \E steps \in {plain} \cup (IF MayApps THEN {keep} ELSE {}) :
            rootPc' = [kind |-> kind, m |-> m, u |-> u, steps |-> steps, i |-> 1]
    /\ rootRuns' = rootRuns + 1
    /\ UNCHANGED closed

\* enable() picks a reopen: a user the command made, that no member runs as.
IsReopen(u) ==
    /\ userExists[u] /\ made[u] /\ ~adopted[u]
    /\ ~\E m2 \in Members : record[m2] = u

\* enable() refuses a reopen for a member that never ran on the user (the
\* .members file is everUid, written at go-on), before any change.
ReopenRefused(m, u) == ReopenOnlyRan /\ IsReopen(u) /\ u \notin everUid[m]

StartEnable(m) ==
    /\ rootPc = Idle /\ ~locked /\ serverUp /\ rootRuns < MaxRootRuns
    /\ mode[m] = "office"
    /\ EnableTarget[m] # "none"
    /\ ~MayJoin => \A m2 \in Members : record[m2] # EnableTarget[m]
    /\ ~ReopenRefused(m, EnableTarget[m])
    /\ LET u == EnableTarget[m]
           \* An adopted mark with no record is an enable --existing-user that
           \* did not finish: the script resumes it.
           kind == IF ~userExists[u] THEN "new"
                   ELSE IF adopted[u] \/ \E m2 \in Members : record[m2] = u THEN "resume"
                   ELSE IF made[u] THEN "reopen" ELSE "existing"
           steps == CASE kind = "new" -> NewOrder
                      [] kind = "resume" -> ResumeOrder
                      [] kind = "reopen" -> ReopenOrder
                      [] OTHER -> ExistingOrder
       IN /\ rootPc' = [kind |-> kind, m |-> m, u |-> u, steps |-> steps, i |-> 1]
          /\ closed' = closed \ {u}
    /\ rootRuns' = rootRuns + 1

\* An enable that enable() refuses before any change (task 7db754d2).
RootRefuse ==
    /\ rootPc = Idle /\ ~locked /\ serverUp /\ rootRuns < MaxRootRuns
    /\ \E m \in Members :
          /\ mode[m] = "office"
          /\ EnableTarget[m] # "none"
          /\ ~MayJoin => \A m2 \in Members : record[m2] # EnableTarget[m]
          /\ ReopenRefused(m, EnableTarget[m])
    /\ rootRuns' = rootRuns + 1
    /\ seen' = seen \cup {"reopenRefused"}
    /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired, made,
                   adopted, rootCapable, rcAllowed, shareExists, envFile,
                   linger, lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake,
                   planted, homeData, rootPc, killScan, scanning, killRound,
                   closed, serverUp, locked, lockPc, lockRecord, lockRuns,
                   rootGranted, learned, wrote, signaled, rcStart, widened>>

RootStart ==
    /\ \E m \in Members : StartDisable(m) \/ StartEnable(m)
    /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired, made,
                   adopted, rootCapable, rcAllowed, shareExists, envFile,
                   linger, lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake,
                   planted, homeData, killScan, scanning, killRound, serverUp,
                   locked, lockPc, lockRecord, lockRuns, rootGranted, learned,
                   wrote, signaled, rcStart, widened, seen>>

\* After the last step: a made user's last disable closes it.
Advance ==
    IF rootPc.i = Len(rootPc.steps)
    THEN /\ rootPc' = Idle
         /\ closed' = IF rootPc.kind = "disable" THEN closed \cup {rootPc.u} ELSE closed
    ELSE /\ rootPc' = [rootPc EXCEPT !.i = @ + 1]
         /\ UNCHANGED closed

Step == rootPc.steps[rootPc.i]
Keeps == rootPc # Idle /\ rootPc.steps[1] = "apps-stop"
AppSteps == {"apps-stop", "apps-check", "office-disable"}
U == rootPc.u
M == rootPc.m

\* The variables a root step may change. Each step below lists what it
\* changes; the rest stay.
RootVars == <<procs, mode, record, everUid, userExists, expired, made,
              adopted, rcAllowed, shareExists, envFile, linger, lingerBefore,
              mgrUp, unitOn, unitUp, linkSrc, fake, planted, homeData,
              killScan, scanning, killRound, rcStart, seen>>

Set(f, v) == [f EXCEPT ![U] = v]

\* A kill of every process of U; the user manager is one of them.
KillAllOf ==
    /\ procs' = KillWhere(LAMBDA p : p.uid = U)
    /\ mgrUp' = Set(mgrUp, FALSE)

\* An enable's undo when a later step refuses (the UNDO list of reopen,
\* enable_systemd and enable_existing; resume and a join undo nothing). The
\* new user's undo ends its processes (kill_all_of, then userdel --remove).
\* A reopen's undo expires the account again, then close_reopened ends
\* every process of the user and removes its crontab and at jobs (task
\* 41ecf13c). The existing user's ends only its runner unit.
Undo ==
    /\ rootPc' = Idle
    /\ UNCHANGED closed
    /\ IF rootPc.kind = "reopen"
       THEN /\ unitOn' = Set(unitOn, FALSE)
            /\ unitUp' = Set(unitUp, FALSE)
            /\ fake' = Set(fake, "none")
            /\ linger' = Set(linger, FALSE)
            /\ KillAllOf
            /\ planted' = {t \in planted : ~(t.uid = U /\ t.kind \in {"cron", "at"})}
            /\ envFile' = Set(envFile, FALSE)
            /\ shareExists' = Set(shareExists, FALSE)
            /\ linkSrc' = Set(linkSrc, "none")
            /\ expired' = Set(expired, TRUE)
            /\ UNCHANGED <<userExists, made, adopted, homeData>>
       ELSE IF rootPc.kind = "new"
       THEN /\ unitOn' = Set(unitOn, FALSE)
            /\ unitUp' = Set(unitUp, FALSE)
            /\ fake' = Set(fake, "none")
            /\ linger' = Set(linger, FALSE)
            /\ mgrUp' = Set(mgrUp, FALSE)
            /\ procs' = KillWhere(LAMBDA p : p.uid = U)
            /\ envFile' = Set(envFile, FALSE)
            /\ shareExists' = Set(shareExists, FALSE)
            /\ linkSrc' = Set(linkSrc, "none")
            /\ userExists' = Set(userExists, FALSE)
            /\ made' = Set(made, FALSE)
            /\ homeData' = Set(homeData, {})
            /\ planted' = {t \in planted : t.uid # U \/ t.kind \in {"cron", "at"}}
            /\ UNCHANGED <<expired, adopted>>
       ELSE IF rootPc.kind = "existing"
       THEN LET stop == ~lingerBefore[U] /\ DisableLingerStopsManager IN
            /\ unitOn' = Set(unitOn, FALSE)
            /\ unitUp' = Set(unitUp, FALSE)
            /\ fake' = Set(fake, "none")
            /\ linger' = Set(linger, lingerBefore[U])
            /\ mgrUp' = IF stop THEN Set(mgrUp, FALSE) ELSE mgrUp
            /\ procs' = KillWhere(LAMBDA p : p.uid = U /\ (p.cg = "unit" \/
                          (stop /\ p.cg = "mgr")))
            /\ envFile' = Set(envFile, FALSE)
            /\ shareExists' = Set(shareExists, FALSE)
            /\ linkSrc' = Set(linkSrc, "none")
            /\ adopted' = Set(adopted, FALSE)
            /\ UNCHANGED <<expired, userExists, made, planted, homeData>>
       ELSE UNCHANGED <<unitOn, unitUp, fake, linger, mgrUp, procs, envFile,
                        shareExists, linkSrc, expired, userExists, made,
                        adopted, planted, homeData>>

\* The user manager of u as a process record, for the kill loop's scan.
MgrProc(u) == [uid |-> u, ctl |-> "office", cg |-> "mgr", gen |-> 0]

RootStep ==
    /\ rootPc # Idle
    /\ UNCHANGED <<rootRuns, rootCapable, serverUp, locked, lockPc,
                   lockRecord, lockRuns, rootGranted, learned, wrote,
                   signaled, widened>>
    /\ Step \notin AppSteps => UNCHANGED appUnits
    /\ CASE Step = "apps-stop" ->
              \* The member's runner stops the apps, or root does. A stop may
              \* fail: the command ends and the record stays, unless it
              \* closes the user, whose processes all end below.
              \/ /\ appUnits' = IF StopApps THEN appUnits \ AppsOf(M) ELSE appUnits
                 /\ Advance
                 /\ UNCHANGED RootVars
              \/ /\ StopApps /\ AppsOf(M) # {}
                 /\ UNCHANGED appUnits
                 /\ IF rootPc.kind = "disable"
                    THEN Advance /\ UNCHANGED RootVars
                    ELSE /\ rootPc' = Idle
                         /\ seen' = seen \cup {"appsStopRefused"}
                         /\ UNCHANGED closed
                         /\ UNCHANGED <<procs, mode, record, everUid,
                                        userExists, expired, made, adopted,
                                        rcAllowed, shareExists, envFile,
                                        linger, lingerBefore, mgrUp, unitOn,
                                        unitUp, linkSrc, fake, planted,
                                        homeData, killScan, scanning,
                                        killRound, rcStart>>
         [] Step = "apps-check" ->
              \* It succeeds (A4).
              /\ appUnits' = IF CheckApps THEN appUnits \ AppsOf(M) ELSE appUnits
              /\ seen' = IF AppsOf(M) # {}
                         THEN seen \cup {"appsChecked-" \o rootPc.kind} ELSE seen
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired,
                             made, adopted, rcAllowed, shareExists, envFile,
                             linger, lingerBefore, mgrUp, unitOn, unitUp,
                             linkSrc, fake, planted, homeData, killScan,
                             scanning, killRound, rcStart>>
         [] Step = "useradd" ->
              /\ userExists' = Set(userExists, TRUE)
              /\ made' = Set(made, TRUE)
              /\ expired' = Set(expired, FALSE)
              /\ homeData' = Set(homeData, {})
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, adopted, rcAllowed,
                             shareExists, envFile, linger, lingerBefore, mgrUp,
                             unitOn, unitUp, linkSrc, fake, planted, killScan,
                             scanning, killRound, rcStart, seen>>
         [] Step \in {"home-close", "made-mark"} ->
              /\ Advance
              /\ UNCHANGED RootVars
         [] Step = "adopt-mark" ->
              /\ adopted' = Set(adopted, TRUE)
              /\ lingerBefore' = Set(lingerBefore, linger[U])
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired,
                             made, rcAllowed, shareExists, envFile, linger,
                             mgrUp, unitOn, unitUp, linkSrc, fake, planted,
                             homeData, killScan, scanning, killRound, rcStart, seen>>
         [] Step = "unexpire" ->
              /\ expired' = Set(expired, FALSE)
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, made,
                             adopted, rcAllowed, shareExists, envFile, linger,
                             lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart, seen>>
         [] Step = "share" ->
              /\ shareExists' = Set(shareExists, TRUE)
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired,
                             made, adopted, rcAllowed, envFile, linger,
                             lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart, seen>>
         [] Step = "prepare" ->
              /\ \E src \in LinkSrcs(U) : linkSrc' = Set(linkSrc, src)
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired,
                             made, adopted, rcAllowed, shareExists, envFile,
                             linger, lingerBefore, mgrUp, unitOn, unitUp, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart, seen>>
         [] Step = "env" ->
              /\ envFile' = Set(envFile, TRUE)
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired,
                             made, adopted, rcAllowed, shareExists, linger,
                             lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart, seen>>
         [] Step = "linger" ->
              \* enable-linger starts user@ at once (K9), unless the account
              \* is expired (K7).
              /\ linger' = Set(linger, TRUE)
              /\ mgrUp' = Set(mgrUp, mgrUp[U] \/ ~expired[U])
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired,
                             made, adopted, rcAllowed, shareExists, envFile,
                             lingerBefore, unitOn, unitUp, linkSrc, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart, seen>>
         [] Step = "unit-start" ->
              /\ unitOn' = Set(unitOn, TRUE)
              /\ unitUp' = Set(unitUp, TRUE)
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired,
                             made, adopted, rcAllowed, shareExists, envFile,
                             linger, lingerBefore, mgrUp, linkSrc, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart, seen>>
         [] Step = "root-check" ->
              \* can_become_root. enable_existing records it (ROOT_CAPABLE);
              \* resume lets it pass only for an adopted user.
              IF rootPc.kind = "existing"
              THEN /\ rcAllowed' = Set(rcAllowed, rootCapable[U])
                   /\ Advance
                   /\ UNCHANGED <<procs, mode, record, everUid, userExists,
                                  expired, made, adopted, shareExists, envFile,
                                  linger, lingerBefore, mgrUp, unitOn, unitUp,
                                  linkSrc, fake, planted, homeData, killScan,
                                  scanning, killRound, rcStart, seen>>
              ELSE IF rootCapable[U] /\ ~(rootPc.kind = "resume" /\ adopted[U])
              THEN /\ seen' = seen \cup {"rootCheckRefused"}
                   /\ Undo
                   /\ UNCHANGED <<mode, record, everUid, rcAllowed,
                                  lingerBefore, killScan, scanning, killRound,
                                  rcStart>>
              ELSE /\ Advance
                   /\ UNCHANGED RootVars
         [] Step = "go-on" ->
              \* The office checks and connects (30 s), then records the user
              \* and holds the member: its office-user processes end. The
              \* witnesses see which kind of enable got here.
              IF unitUp[U] /\ ConnectOk(U)
              THEN /\ record' = [record EXCEPT ![M] = U]
                   /\ mode' = [mode EXCEPT ![M] = "isolated"]
                   /\ everUid' = [everUid EXCEPT ![M] = @ \cup {U}]
                   /\ homeData' = Set(homeData, homeData[U] \cup {M})
                   /\ procs' = KillWhere(LAMBDA p : p.uid = "O" /\ p.ctl = M)
                   /\ seen' = seen \cup {"enabled-" \o rootPc.kind}
                   /\ Advance
                   /\ UNCHANGED <<userExists, expired, made, adopted, rcAllowed,
                                  shareExists, envFile, linger, lingerBefore,
                                  mgrUp, unitOn, unitUp, linkSrc, fake, planted,
                                  killScan, scanning, killRound, rcStart>>
              ELSE /\ seen' = seen \cup {"goOnRefused"}
                                 \cup (IF PrivateGroupCheck /\ ~PrivateOk(U)
                                       THEN {"privateGroupRefused"} ELSE {})
                   /\ Undo
                   /\ UNCHANGED <<mode, record, everUid, rcAllowed,
                                  lingerBefore, killScan, scanning, killRound,
                                  rcStart>>
         [] Step = "office-disable" /\ ~Keeps /\ MayApps /\ ~unitUp[U] ->
              \* Without --keep-files the member's runner must answer
              \* (memberRunnerAnswers), with or without an app: refused.
              \* With MayApps FALSE no disable has the --keep-files steps,
              \* which would do nothing more there: the plain steps stand for
              \* both kinds, so they pass with the runner down. Without
              \* MayApps in this guard, those models would lose the disable
              \* whose runner is down, and no witness would show it.
              /\ rootPc' = Idle
              /\ seen' = seen \cup {IF AppsOf(M) = {} THEN "disableRefused-noApp"
                                    ELSE "disableRefused-app"}
              /\ UNCHANGED <<closed, appUnits>>
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired,
                             made, adopted, rcAllowed, shareExists, envFile,
                             linger, lingerBefore, mgrUp, unitOn, unitUp,
                             linkSrc, fake, planted, homeData, killScan,
                             scanning, killRound, rcStart>>
         [] Step = "office-disable" ->
              \* member-move-out.ts: hold the member (its agents' process
              \* groups end through the runner), move the files back, forget
              \* the record. Files outside the agent space stay (K11).
              \* The apps move to the office through the runner; with
              \* --keep-files nothing stops here that apps-stop left, and
              \* the runner may be gone.
              /\ seen' = IF Keeps /\ ~unitUp[U]
                         THEN seen \cup {"keptRunnerDown"} ELSE seen
              /\ appUnits' = IF Keeps THEN appUnits ELSE appUnits \ AppsOf(M)
              /\ record' = [record EXCEPT ![M] = "none"]
              /\ mode' = [mode EXCEPT ![M] = IF @ = "removed" THEN @ ELSE "office"]
              /\ procs' = KillWhere(LAMBDA p : p.ctl = M /\ p.cg = "unit" /\ p.gen = 0)
              /\ Advance
              /\ UNCHANGED <<everUid, userExists, expired, made, adopted,
                             rcAllowed, shareExists, envFile, linger,
                             lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart>>
         [] Step = "unit-stop" ->
              \* systemctl disable --now: the unit's cgroup ends and its run
              \* dir goes (K5).
              /\ unitOn' = Set(unitOn, FALSE)
              /\ unitUp' = Set(unitUp, FALSE)
              /\ fake' = Set(fake, "none")
              /\ procs' = KillWhere(LAMBDA p : p.uid = U /\ p.cg = "unit")
              /\ Advance
              /\ UNCHANGED <<mode, record, everUid, userExists, expired, made,
                             adopted, rcAllowed, shareExists, envFile, linger,
                             lingerBefore, mgrUp, linkSrc, planted, homeData,
                             killScan, scanning, killRound, rcStart, seen>>
         [] Step = "terminate-user" ->
              \* loginctl terminate-user: the user's slice (K8).
              /\ procs' = KillWhere(LAMBDA p : p.uid = U /\ p.cg \in {"sess", "mgr"})
              /\ mgrUp' = Set(mgrUp, FALSE)
              /\ Advance
              /\ UNCHANGED <<mode, record, everUid, userExists, expired, made,
                             adopted, rcAllowed, shareExists, envFile, linger,
                             lingerBefore, unitOn, unitUp, linkSrc, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart, seen>>
         [] Step \in {"disable-linger", "linger-restore"} ->
              LET on == Step = "linger-restore" /\ lingerBefore[U]
                  stop == ~on /\ DisableLingerStopsManager
              IN /\ linger' = Set(linger, on)
                 /\ mgrUp' = IF stop THEN Set(mgrUp, FALSE) ELSE mgrUp
                 /\ procs' = IF stop
                             THEN KillWhere(LAMBDA p : p.uid = U /\ p.cg = "mgr")
                             ELSE procs
                 /\ Advance
                 /\ UNCHANGED <<mode, record, everUid, userExists, expired,
                                made, adopted, rcAllowed, shareExists, envFile,
                                lingerBefore, unitOn, unitUp, linkSrc, fake,
                                planted, homeData, killScan, scanning,
                                killRound, rcStart, seen>>
         [] Step = "kill-loop" ->
              \* The old code (mutants only): while pgrep -u && tries++ < 20:
              \* pkill -KILL -u.
              \* Non-atomic (K12, G3): one step reads the list, a later one
              \* kills what it read.
              \* The user manager (systemd --user) is a process of U: a
              \* scan sees it, as the record MgrProc(U).
              LET mine == {p \in procs : p.uid = U}
                          \cup (IF mgrUp[U] THEN {MgrProc(U)} ELSE {}) IN
              IF scanning
              THEN /\ procs' = procs \ killScan
                   /\ mgrUp' = IF MgrProc(U) \in killScan THEN Set(mgrUp, FALSE) ELSE mgrUp
                   /\ killScan' = {}
                   /\ scanning' = FALSE
                   /\ killRound' = IF killRound + 1 = KillRounds THEN 0 ELSE killRound + 1
                   /\ IF killRound + 1 = KillRounds THEN Advance
                      ELSE UNCHANGED <<rootPc, closed>>
                   /\ UNCHANGED <<mode, record, everUid, userExists, expired,
                                  made, adopted, rcAllowed, shareExists,
                                  envFile, linger, lingerBefore, unitOn,
                                  unitUp, linkSrc, fake, planted, homeData,
                                  rcStart, seen>>
              ELSE IF mine = {}
              THEN /\ killRound' = 0
                   /\ Advance
                   /\ UNCHANGED <<procs, mode, record, everUid, userExists,
                                  expired, made, adopted, rcAllowed,
                                  shareExists, envFile, linger, lingerBefore,
                                  mgrUp, unitOn, unitUp, linkSrc, fake, planted,
                                  homeData, killScan, scanning, rcStart, seen>>
              ELSE IF NonAtomicPkill
              THEN /\ killScan' = mine
                   /\ scanning' = TRUE
                   /\ UNCHANGED <<procs, mode, record, everUid, userExists,
                                  expired, made, adopted, rcAllowed,
                                  shareExists, envFile, linger, lingerBefore,
                                  mgrUp, unitOn, unitUp, linkSrc, fake, planted,
                                  homeData, killRound, rcStart, seen, rootPc,
                                  closed>>
              ELSE /\ KillAllOf
                   /\ killRound' = IF killRound + 1 = KillRounds THEN 0 ELSE killRound + 1
                   /\ IF killRound + 1 = KillRounds THEN Advance
                      ELSE UNCHANGED <<rootPc, closed>>
                   /\ UNCHANGED <<mode, record, everUid, userExists, expired,
                                  made, adopted, rcAllowed, shareExists,
                                  envFile, linger, lingerBefore, unitOn,
                                  unitUp, linkSrc, fake, planted, homeData,
                                  killScan, scanning, rcStart, seen>>
         [] Step = "kill-all" ->
              \* kill_all_of: kill -KILL -- -1 as the user: the kernel
              \* signals every process of the uid with no fork in between
              \* (K12).
              /\ KillAllOf
              /\ Advance
              /\ UNCHANGED <<mode, record, everUid, userExists, expired, made,
                             adopted, rcAllowed, shareExists, envFile, linger,
                             lingerBefore, unitOn, unitUp, linkSrc, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart, seen>>
         [] Step \in {"crontab-remove", "at-remove"} ->
              LET k == IF Step = "crontab-remove" THEN "cron" ELSE "at"
              IN /\ planted' = {t \in planted : ~(t.uid = U /\ t.kind = k)}
                 /\ Advance
                 /\ UNCHANGED <<procs, mode, record, everUid, userExists,
                                expired, made, adopted, rcAllowed, shareExists,
                                envFile, linger, lingerBefore, mgrUp, unitOn,
                                unitUp, linkSrc, fake, homeData, killScan,
                                scanning, killRound, rcStart, seen>>
         [] Step = "share-remove" ->
              /\ shareExists' = Set(shareExists, FALSE)
              /\ linkSrc' = Set(linkSrc, "none")
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired,
                             made, adopted, rcAllowed, envFile, linger,
                             lingerBefore, mgrUp, unitOn, unitUp, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart, seen>>
         [] Step = "env-remove" ->
              \* disable_adopted removes the adopted mark with the env file.
              /\ envFile' = Set(envFile, FALSE)
              /\ adopted' = IF rootPc.kind = "disable-adopted"
                             THEN Set(adopted, FALSE) ELSE adopted
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired,
                             made, rcAllowed, shareExists, linger,
                             lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart, seen>>
         [] Step = "expire" ->
              \* usermod --lock --expiredate 1.
              /\ expired' = Set(expired, TRUE)
              /\ Advance
              /\ UNCHANGED <<procs, mode, record, everUid, userExists, made,
                             adopted, rcAllowed, shareExists, envFile, linger,
                             lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake,
                             planted, homeData, killScan, scanning, killRound,
                             rcStart, seen>>

\* The command dies between two steps (SIGKILL; no undo).
RootDies ==
    /\ RootMayStop
    /\ rootPc # Idle
    /\ rootPc' = Idle
    /\ killScan' = {}
    /\ scanning' = FALSE
    /\ killRound' = 0
    /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired, made,
                   adopted, rootCapable, rcAllowed, shareExists, envFile,
                   linger, lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake,
                   planted, homeData, rootRuns, closed, serverUp, locked,
                   lockPc, lockRecord, lockRuns, rootGranted, learned, wrote,
                   signaled, rcStart, widened, seen>>

(***************************************************************************)
(* Rescue: lockdown --stop and unlock (scripts/rescue-root.sh). The locked *)
(* office answers no admin verb, so no root command runs while locked (A1).*)
(***************************************************************************)
LockStart ==
    /\ MayLock /\ ~locked /\ lockRuns = 0 /\ rootPc = Idle
    /\ locked' = TRUE
    /\ lockPc' = 1
    /\ lockRuns' = 1
    /\ UNCHANGED <<procs, mode, record, everUid, userExists, expired, made,
                   adopted, rootCapable, rcAllowed, shareExists, envFile,
                   linger, lingerBefore, mgrUp, unitOn, unitUp, linkSrc, fake,
                   planted, homeData, rootPc, killScan, scanning, killRound,
                   rootRuns, closed, serverUp, lockRecord, rootGranted,
                   learned, wrote, signaled, rcStart, widened, seen>>

\* member_uid: a .env of this office and a passwd entry.
OfficeMemberUser(u) == envFile[u] /\ userExists[u]

LockStep ==
    /\ locked /\ lockPc \in 1..LockLen
    /\ lockPc' = lockPc + 1
    /\ LET s == LOCKDOWN_STOP_STEPS[lockPc] IN
       CASE s = "office-stop" ->
              \* The office stops; the runner ends each connection's process
              \* group (gen 0); a process that left its group stays.
              /\ serverUp' = FALSE
              /\ procs' = KillWhere(LAMBDA p : p.cg = "office" \/
                                   (p.cg = "unit" /\ p.gen = 0))
              /\ UNCHANGED <<linger, mgrUp, lockRecord>>
         [] s = "kill-leftovers" ->
              /\ procs' = KillWhere(LAMBDA p : p.uid = "O")
              /\ UNCHANGED <<serverUp, linger, mgrUp, lockRecord>>
         [] s = "linger-off" ->
              LET on == {u \in MemberUids : OfficeMemberUser(u) /\ linger[u]}
              IN /\ lockRecord' = lockRecord \cup on
                 /\ linger' = [u \in MemberUids |-> linger[u] /\ u \notin on]
                 /\ UNCHANGED <<procs, serverUp, mgrUp>>
         [] s = "manager-stop" ->
              LET us == {u \in MemberUids : OfficeMemberUser(u)}
              IN /\ mgrUp' = [u \in MemberUids |-> mgrUp[u] /\ u \notin us]
                 /\ procs' = KillWhere(LAMBDA p : p.uid \in us /\ p.cg = "mgr")
                 /\ UNCHANGED <<serverUp, linger, lockRecord>>
    /\ UNCHANGED <<mode, record, everUid, userExists, expired, made, adopted,
                   rootCapable, rcAllowed, shareExists, envFile, lingerBefore,
                   unitOn, unitUp, linkSrc, fake, planted, homeData, rootPc,
                   killScan, scanning, killRound, rootRuns, closed, locked,
                   lockRuns, rootGranted, learned, wrote, signaled, rcStart,
                   widened, seen>>

\* unlock, one step of UNLOCK_STEPS at a time: linger again for each
\* recorded user still of this office (start_member_managers), then the
\* office starts (start_again).
UnlockStep ==
    /\ locked /\ lockPc > LockLen
    /\ LET s == UNLOCK_STEPS[lockPc - LockLen]
           last == lockPc - LockLen = Len(UNLOCK_STEPS)
       IN /\ lockPc' = IF last THEN 0 ELSE lockPc + 1
          /\ locked' = ~last
          /\ CASE s = "linger-on-recorded" ->
                   LET on == IF UnlockOnlyRecorded
                             THEN {u \in lockRecord : OfficeMemberUser(u)}
                             ELSE {u \in MemberUids : OfficeMemberUser(u)}
                   IN /\ linger' = [u \in MemberUids |-> linger[u] \/ u \in on]
                      /\ mgrUp' = [u \in MemberUids |-> mgrUp[u] \/ (u \in on /\ ~expired[u])]
                      /\ widened' = (widened \/ \E u \in on : u \notin lockRecord /\ ~linger[u])
                      /\ lockRecord' = {}
                      /\ UNCHANGED <<procs, serverUp>>
               [] s = "office-start" ->
                   /\ procs' = procs \cup {[uid |-> "O", ctl |-> "office", cg |-> "office", gen |-> 0]}
                   /\ serverUp' = TRUE
                   /\ UNCHANGED <<linger, mgrUp, widened, lockRecord>>
    /\ UNCHANGED <<mode, record, everUid, userExists, expired, made, adopted,
                   rootCapable, rcAllowed, shareExists, envFile, lingerBefore,
                   unitOn, unitUp, linkSrc, fake, planted, homeData, rootPc,
                   killScan, scanning, killRound, rootRuns, closed, lockRuns,
                   rootGranted, learned, wrote, signaled, rcStart, seen>>

Next ==
    \/ /\ \/ \E p \in procs : Attack(p)
          \/ \E m \in Members : SpawnAgent(m) \/ SpawnMisrouted(m) \/ Remove(m)
          \/ Daemon
          \/ RootGrant
          \/ RootStart
          \/ RootRefuse
          \/ RootDies
          \/ LockStart \/ LockStep \/ UnlockStep
       /\ UNCHANGED appUnits
    \/ RootStep
    \/ \E m \in Members : AppStart(m)

Spec == Init /\ [][Next]_vars

(***************************************************************************)
(* Properties.                                                             *)
(***************************************************************************)
\* An isolated or removed member's code never learns the office's data or
\* another member's (files, uploads, a process's env or turn handles).
NoForeignRead == \A e \in learned : e.what \in Allowed(e.who)

\* ... never writes a file that the office, root or another member's user
\* owns (a linkSrc runtime file is the office's code file).
NoForeignWrite == \A e \in wrote : e.owner \in everUid[e.who]

\* ... never signals (kill, ptrace) a process of root, the office or
\* another member, also through the office.
NoForeignSignal ==
    \A e \in signaled : e.tuid \in everUid[e.who] /\ e.tctl \in Allowed(e.who)

\* ... never runs as a uid other than the member users it was isolated on.
NoForeignExec ==
    \A p \in procs : (p.ctl \in Members /\ mode[p.ctl] # "office") => p.uid \in everUid[p.ctl]

\* hostFor never starts an isolated member's agent as the office user.
NeverFallsBack ==
    \A p \in procs : (p.ctl \in Members /\ p.uid = "O") => mode[p.ctl] = "office"

\* No process starts as a member user that can become root, unless go-on
\* recorded it so (an adopted root-capable user, which the page warns of).
NoRootCapableStart == ~rcStart

\* After the last disable of a user the command made: nothing of that user
\* runs or can start, and its paths are gone.
DisableCloses ==
    \A u \in closed :
        /\ \A p \in procs : p.uid # u
        /\ ~unitOn[u] /\ ~unitUp[u] /\ ~shareExists[u] /\ ~envFile[u]
        /\ ~linger[u] /\ ~mgrUp[u] /\ expired[u]
        /\ \A t \in planted : ~(t.uid = u /\ t.kind \in {"cron", "at"})

\* A removed member has no record and runs no code anywhere.
RemovedRunsNothing ==
    /\ \A m \in Members : mode[m] = "removed" => record[m] = "none"
    /\ \A p \in procs : p.ctl \in Members => mode[p.ctl] # "removed"

\* While no root command runs, an app runs only as the user that its member's
\* record names, where the office sees it and can stop it.
AppsRunWhereRecorded ==
    rootPc = Idle => \A a \in appUnits : mgrUp[a.u] => record[a.m] = a.u

\* The unlock lingers only users the lockdown found lingering.
RescueNeverWidens == ~widened

\* Probe (H3, README): while locked after lockdown --stop, no member user
\* runs a process.
LockdownStopsMemberCode ==
    (locked /\ lockPc = LockLen + 1) => \A p \in procs : p.uid \notin MemberUids

(***************************************************************************)
(* Witnesses: each must be violated, so the step it names is reachable.    *)
(***************************************************************************)
W_AgentRuns == ~\E p \in procs : p.cg = "unit" /\ p.ctl \in Members
W_Fork == ~\E p \in procs : p.gen = 1
W_FakeEnv == "fakeEnv" \notin seen
W_BrokerOwn == "brokerOwn" \notin seen
W_RunnerRefused == "runnerRefused" \notin seen
W_NotReady == "notReady" \notin seen
\* A runtime links another share's copy, and one outlives that share.
W_RuntimeLinked == ~\E u \in MemberUids : linkSrc[u] \in MemberUids
W_LinkOutlivesSource == ~\E u \in MemberUids :
    linkSrc[u] \in MemberUids /\ shareExists[u] /\ ~shareExists[linkSrc[u]]
W_CronFired == ~\E p \in procs : p.cg = "cron"
W_SshLogin == ~\E p \in procs : p.cg = "sess" /\ p.uid \in MemberUids
W_UserUnitFired == ~\E p \in procs : p.cg = "mgr"
W_DisableDone == closed = {}
\* A disable and an enable both ended, and every member has a record.
W_ReEnabled == ~(rootRuns >= 2 /\ rootPc = Idle /\ \A m \in Members : record[m] # "none")
W_Removed == ~\E m \in Members : mode[m] = "removed"
W_RootCheckRefused == "rootCheckRefused" \notin seen
\* enable() refuses a reopen for a member that never ran on the user.
W_ReopenRefused == "reopenRefused" \notin seen
\* Each kind of enable passes go-on (in its own model, check.sh).
W_EnableNew == "enabled-new" \notin seen
W_EnableReopen == "enabled-reopen" \notin seen
W_EnableExisting == "enabled-existing" \notin seen
W_EnableResume == "enabled-resume" \notin seen
\* go-on refuses a primary group another user is in.
W_PrivateGroupRefused == "privateGroupRefused" \notin seen
W_KillLoopScans == ~scanning
\* A disable with --keep-files ends because an app did not stop.
W_AppsStopRefused == "appsStopRefused" \notin seen
\* The second stop of each kind of disable finds an app.
W_AppsCheckedShared == "appsChecked-disable-shared" \notin seen
W_AppsCheckedAdopted == "appsChecked-disable-adopted" \notin seen
W_AppsCheckedLast == "appsChecked-disable" \notin seen
\* A disable without --keep-files is refused while the runner is down, for a
\* member with an app and for one with none.
W_DisableRefusedApp == "disableRefused-app" \notin seen
W_DisableRefusedNoApp == "disableRefused-noApp" \notin seen
\* A disable with --keep-files gives the member up while the runner is down.
W_KeepRunnerDown == "keptRunnerDown" \notin seen
\* An app runs while no root command runs, after a user opened again.
W_AppsAfterReopen == ~("enabled-reopen" \in seen /\ rootPc = Idle
                       /\ \E a \in appUnits : mgrUp[a.u])
W_LockedStopped == ~(locked /\ lockPc = LockLen + 1)
W_Unlocked == ~(lockRuns = 1 /\ ~locked)
=============================================================================
