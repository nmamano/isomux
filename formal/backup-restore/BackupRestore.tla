--------------------------- MODULE BackupRestore ---------------------------
\* Backup and restore (formal/backup-restore/README.md): what a backup copy
\* holds, a restore as the runbook does it (internal-docs/backup-restore.md,
\* "Restoring": the whole state root aside, the copy in, no merge, then a
\* boot), and what a restore brings back that a revoke, a delete, a kill, a
\* lock or a lower access level ended.

EXTENDS Naturals, FiniteSets

\* BEGIN CONFORMANCE
\* Where each kind of credential lives. "inBackup": a file of the state root
\* that the daily backup copies, so a restore puts back the copy's version.
\* "excluded": a file the backup leaves out (BACKUP_EXCLUSIONS), so a restore
\* leaves the state root without it. "memory": the server holds it only in
\* memory, so the stop that a restore needs ends it.
KIND_STORE == {
  <<"session", "inBackup">>,
  <<"link", "inBackup">>,
  <<"apiToken", "inBackup">>,
  <<"browser", "inBackup">>,
  <<"computer", "inBackup">>,
  <<"appSession", "inBackup">>,
  <<"email", "inBackup">>,
  <<"secret", "excluded">>,
  <<"agentToken", "memory">>,
  <<"code", "memory">>
}
\* The file of each kind, relative to the state root ("" for memory). A
\* member's secrets: "secrets/users/<userId>.json", here for user u1.
KIND_FILE == {
  <<"session", "sessions.json">>,
  <<"link", "invites.json">>,
  <<"apiToken", "api-tokens.json">>,
  <<"browser", "browser-connections.json">>,
  <<"computer", "computers.json">>,
  <<"appSession", "app-sessions.json">>,
  <<"email", "mail/member-emails.json">>,
  <<"secret", "secrets/users/u1.json">>,
  <<"agentToken", "">>,
  <<"code", "">>
}
\* Every state-root file the model says a copy holds: the credential files
\* above (a member's sign-in email is a way in: mail sign-in), the member
\* records (users.json), the removed members' index, the agents with their
\* access level, the member OS users, and the state-root lock marker.
IN_BACKUP_FILES == {
  "sessions.json", "invites.json", "api-tokens.json",
  "browser-connections.json", "computers.json", "app-sessions.json",
  "users.json", "removed-members.json", "agents.json",
  "member-os-users.json", "mail/member-emails.json", "LOCKDOWN"
}
\* State-root paths the model says a copy leaves out: the secret store (with
\* its placeholder key), the removed members' archive (variables and secret
\* shapes), the webhook secrets, the MCP server registrations, the Web Push
\* devices, a member's managed variables, and the client secret and the refresh
\* tokens of company sign-in.
EXCLUDED_PATHS == {
  "secrets/office.json", "secrets/users/u1.json", "secrets/placeholder.key",
  "removed-members/u1/connections.json", "removed-members/u1/user.env",
  "webhooks/secrets.json", "mcp-servers/users/u1.json", "web-push.json",
  "user-env/u1.env", "company-sign-in/client-secret",
  "company-sign-in/refresh-tokens.json"
}
\* The files a lockdown moves aside (QUARANTINED_FILES). No kind has the two of
\* company sign-in.
LOCK_FILES == {
  "sessions.json", "api-tokens.json", "invites.json",
  "browser-connections.json", "computers.json",
  "company-sign-in/client-secret", "company-sign-in/refresh-tokens.json"
}
\* END CONFORMANCE

CONSTANTS
    Bugs,        \* defects put back (README "Mutants")
    KnownGaps,   \* gaps the board tracks; a property excuses only these
    Kinds,       \* the credential kinds this model runs (a subset of KIND_STORE)
    MemberOps,   \* TRUE: member delete, restore and purge run
    AgentOps,    \* TRUE: the agent's level, kill, role and OS user change
    LockOps,     \* TRUE: lockdown and unlock run
    RootInstall, \* TRUE: a lock writes the root marker (/etc/isomux/lockdown)
    MaxBackups,  \* copies taken per behaviour
    MaxRestores  \* restores per behaviour

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps

\* The two tables as functions.
AllKinds == {p[1] : p \in KIND_STORE}
KindStore(k) == (CHOOSE p \in KIND_STORE : p[1] = k)[2]
KindFile(k) == (CHOOSE p \in KIND_FILE : p[1] = k)[2]

ASSUME Kinds \subseteq AllKinds

\* Where a kind lives, with the mutants that move one.
Store(k) ==
  IF k = "secret" /\ Bug("backupSecrets") THEN "inBackup"
  ELSE IF k = "agentToken" /\ Bug("agentTokenOnDisk") THEN "inBackup"
  ELSE IF k = "code" /\ Bug("codeOnDisk") THEN "inBackup"
  ELSE KindStore(k)

\* The kinds a lockdown ends: the files it moves aside (LOCK_FILES), and what
\* lives only in memory (the lock stops the office).
LockKinds ==
  {k \in Kinds : \/ KindFile(k) \in LOCK_FILES /\ ~(k = "computer" /\ Bug("computerNotLocked"))
                \/ KindStore(k) = "memory"}

\* The kinds a lock must end: every kind but a secret, which a lock keeps
\* (docs/hosting-reference.md, "Locking the office down"), and the sign-in
\* email, which the lock keeps on purpose: after the unlock, members sign in
\* again by mail.
SignInKinds == Kinds \ {"secret", "email"}

\* The kinds the first boot of a restored copy ends (restored-copy.ts): it
\* moves the same files aside as a lock (quarantineCredentials).
RestoredBootKinds ==
  IF Bug("noRestoredBoot") THEN {}
  ELSE {k \in Kinds : KindFile(k) \in LOCK_FILES}

\* Each kind's gap of NoRevivedCredential: the copy holds its file and the
\* restored boot keeps it. Only the sign-in email, which the boot keeps as a
\* lock does (the copy has no mail account: mail sign-in waits for an owner).
RollbackGap(k) == IF k = "email" THEN "emailRollback" ELSE "none"

\* An agent's access level, narrowest first. A killed agent runs nothing.
Levels == <<"killed", "chat", "standard", "privileged">>
LevelRank(l) == CHOOSE i \in 1..4 : Levels[i] = l
RoleRank(r) == IF r = "owner" THEN 2 ELSE 1
\* Who the agent's processes run as: nobody (an isolated member whose OS user
\* is gone: not ready, fail closed), the member's own OS user, or the office
\* user, which reads the whole state root.
RunAsRank(a) == IF a = "notReady" THEN 0 ELSE IF a = "member" THEN 1 ELSE 2
RunAs(iso, osUser) ==
  IF iso = "none" THEN "office"
  ELSE IF osUser = "open" THEN "member" ELSE "notReady"

\* ---------------------------------------------------------------------------
\* State. One member m; the owner o only acts (never deleted, revoked or
\* demoted). Each credential kind of m has one credential: minted at most
\* once (a new one would be a new name, and the properties are about the old
\* one). The holder (m's browser, device, app, or whoever it leaked to) keeps
\* every credential it was given, so a credential works whenever the server
\* takes it.

VARIABLES
    cred,      \* [Kinds -> {"none", "live", "ended"}]: the server's record
    minted,    \* ghost: kinds ever minted (the holder has them)
    ended,     \* ghost: kinds a revoke, delete, kill or lock ended
    member,    \* "active", "removed" (30 days, restorable), "purged"
    archive,   \* removed-members/<id>: "none", "shapes", "values" (a mutant)
    onPurpose, \* ghost, in the copy: an owner restored m in the app since the delete
    deleted,   \* ghost: m was deleted once
    beforeDel, \* ghost: kinds minted before the delete
    purged,    \* ghost: m was purged once
    level, role, iso, runAs,
    osUser,    \* m's OS user on the box: "none", "open", "closed" (expired)
    stateMark, \* the state-root LOCKDOWN marker
    rootMark,  \* the root marker /etc/isomux/lockdown, outside the root
    lockedOnce,
    beforeLock, \* ghost: kinds minted before the lock
    copy,      \* the backup copy, or [taken |-> FALSE]
    backups, restores,
    pre,       \* ghost: what held just before the last restore
    justRestored, \* ghost: the last step was a restore
    raisedAfter   \* ghost: a raise on purpose after a restore

vars == <<cred, minted, ended, member, archive, onPurpose, deleted,
          beforeDel, purged, level, role, osUser, iso, runAs, stateMark,
          rootMark, lockedOnce, beforeLock, copy, backups, restores, pre,
          justRestored, raisedAfter>>

memberVars == <<member, archive, onPurpose, deleted, beforeDel, purged>>
agentVars == <<level, role, osUser, iso, runAs>>
lockVars == <<stateMark, rootMark, lockedOnce, beforeLock>>
backupVars == <<copy, backups, restores, pre>>

Locked == stateMark \/ rootMark
Active == member = "active"

\* The server takes the credential. An app session is checked against the
\* office session that vouched for it (server/app-auth.ts, revalidateByHash).
Works(k) ==
  /\ k \in minted
  /\ cred[k] = "live"
  /\ Active
  /\ ~Locked
  /\ k = "appSession" => ("session" \in Kinds /\ cred["session"] = "live")

NoCopy == [taken |-> FALSE, cred |-> [k \in Kinds |-> "none"], member |-> "active",
           level |-> "standard", role |-> "owner",
           iso |-> "none", stateMark |-> FALSE, rootMark |-> FALSE,
           onPurpose |-> FALSE]
NoPre == [level |-> "standard", role |-> "owner", runAs |-> "office",
          iso |-> "none", locked |-> FALSE, rootMark |-> FALSE]

Init ==
  /\ cred = [k \in Kinds |-> "none"]
  /\ minted = {} /\ ended = {}
  /\ member = "active" /\ archive = "none"
  /\ onPurpose = FALSE /\ deleted = FALSE /\ beforeDel = {} /\ purged = FALSE
  /\ level = "standard" /\ role = "owner" /\ osUser = "none" /\ iso = "none"
  /\ runAs = "office"
  /\ stateMark = FALSE /\ rootMark = FALSE /\ lockedOnce = FALSE
  /\ beforeLock = {}
  /\ copy = NoCopy /\ backups = 0 /\ restores = 0 /\ pre = NoPre
  /\ justRestored = FALSE /\ raisedAfter = FALSE

\* Every step but Restore clears justRestored.
Step(A) == A /\ justRestored' = FALSE

\* ---------------------------------------------------------------------------
\* Credentials. A locked office serves nothing (server/locked-office.ts).

\* An app session is made from a live office session and bound to it
\* (server/app-auth.ts): here, to m's one session.
Mint(k) ==
  /\ ~Locked /\ Active /\ k \notin minted
  /\ k = "appSession" => ("session" \in Kinds /\ cred["session"] = "live")
  /\ cred' = [cred EXCEPT ![k] = "live"]
  /\ minted' = minted \cup {k}
  /\ UNCHANGED <<ended, memberVars, agentVars, lockVars, backupVars, raisedAfter>>

\* One credential ends: a sign-out, a token revoke, a device unpair, a secret
\* delete, a code that expires or is used, an agent token revoked at a kill.
End(k) ==
  /\ ~Locked /\ cred[k] = "live"
  /\ cred' = [cred EXCEPT ![k] = "ended"]
  /\ ended' = ended \cup {k}
  /\ UNCHANGED <<minted, memberVars, agentVars, lockVars, backupVars, raisedAfter>>

\* Admin revoke (revokeSignIns, one mutex section): the sessions, the unused
\* links, the sign-in email and the paired devices with their pending codes.
RevokeKinds ==
  {"session", "link", "email", "browser", "computer", "code"} \cap Kinds
AdminRevoke ==
  /\ ~Locked /\ Active
  /\ \E k \in RevokeKinds : cred[k] = "live"
  /\ cred' = [k \in Kinds |-> IF k \in RevokeKinds /\ cred[k] = "live"
                              THEN "ended" ELSE cred[k]]
  /\ ended' = ended \cup {k \in RevokeKinds : cred[k] = "live"}
  /\ UNCHANGED <<minted, memberVars, agentVars, lockVars, backupVars, raisedAfter>>

\* ---------------------------------------------------------------------------
\* Members (server/office-users-routes.ts). The delete, in its order: the
\* archive (variables and secret shapes, no values), then the member's
\* secrets, sign-ins and API tokens, then the devices with the record, then
\* the sessions, links and the sign-in email. The steps of the delete are
\* one step here:
\* formal/sign-in proves the interleavings of its parts.

DelEnds == {k \in Kinds : ~(k = "apiToken" /\ Bug("deleteKeepsTokens"))}
DeleteMember ==
  /\ MemberOps /\ ~Locked /\ Active /\ ~deleted
  /\ archive' = IF Bug("archiveKeepsValues") /\ "secret" \in Kinds
                   /\ cred["secret"] = "live"
                THEN "values" ELSE "shapes"
  /\ cred' = [k \in Kinds |-> IF k \in DelEnds /\ cred[k] = "live"
                              THEN "ended" ELSE cred[k]]
  /\ ended' = ended \cup {k \in DelEnds : cred[k] = "live"}
  /\ member' = "removed"
  /\ deleted' = TRUE /\ onPurpose' = FALSE /\ beforeDel' = minted
  /\ UNCHANGED <<minted, purged, agentVars, lockVars, backupVars, raisedAfter>>

\* An owner restores a removed member (restore in office-users-routes.ts):
\* the variables and the secret shapes back, no value, no credential.
MemberRestore ==
  /\ MemberOps /\ ~Locked /\ member = "removed"
  /\ cred' = IF archive = "values" THEN [cred EXCEPT !["secret"] = "live"]
             ELSE cred
  /\ member' = "active" /\ archive' = "none" /\ onPurpose' = TRUE
  /\ UNCHANGED <<minted, ended, deleted, beforeDel, purged, agentVars,
                 lockVars, backupVars, raisedAfter>>

\* After 30 days, or Delete now: the index entry and the archive go.
Purge ==
  /\ MemberOps /\ ~Locked /\ member = "removed"
  /\ member' = "purged" /\ archive' = "none" /\ purged' = TRUE
  /\ UNCHANGED <<cred, minted, ended, onPurpose, deleted, beforeDel,
                 agentVars, lockVars, backupVars, raisedAfter>>

\* ---------------------------------------------------------------------------
\* The agent of m. Its level, its manager's role and its OS user. A raise and
\* a revive are on purpose; the rest narrow.

SetLevel(l) ==
  /\ AgentOps /\ ~Locked /\ level # "killed" /\ l # "killed" /\ l # level
  /\ level' = l
  /\ raisedAfter' = (raisedAfter \/ (restores > 0 /\ LevelRank(l) > LevelRank(level)))
  /\ UNCHANGED <<cred, minted, ended, memberVars, role, osUser, iso, runAs,
                 lockVars, backupVars>>

\* A kill revokes the agent's token (revokeAgentToken).
Kill ==
  /\ AgentOps /\ ~Locked /\ level # "killed"
  /\ level' = "killed"
  /\ IF "agentToken" \in Kinds /\ cred["agentToken"] = "live"
     THEN /\ cred' = [cred EXCEPT !["agentToken"] = "ended"]
          /\ ended' = ended \cup {"agentToken"}
     ELSE UNCHANGED <<cred, ended>>
  /\ UNCHANGED <<minted, memberVars, role, osUser, iso, runAs, lockVars,
                 backupVars, raisedAfter>>

Demote ==
  /\ AgentOps /\ ~Locked /\ role = "owner"
  /\ role' = "member"
  /\ UNCHANGED <<cred, minted, ended, memberVars, level, osUser, iso, runAs,
                 lockVars, backupVars, raisedAfter>>

\* The root command makes the OS user (or reopens the closed one: an enable
\* runs again on an entry that is not ready) and starts its runner unit.
\* Disable expires the account and stops the runner; the user and its home
\* stay (internal-docs/member-os-user-design.md, section 2.5), so only
\* `disable --delete-user` or a new box leaves no OS user.
EnableIso ==
  /\ AgentOps /\ ~Locked /\ osUser # "open"
  /\ iso' = "isolated" /\ osUser' = "open" /\ runAs' = "member"
  /\ UNCHANGED <<cred, minted, ended, memberVars, level, role, lockVars,
                 backupVars, raisedAfter>>
DisableIso ==
  /\ AgentOps /\ ~Locked /\ iso = "isolated"
  /\ iso' = "none" /\ runAs' = "office"
  /\ osUser' = IF osUser = "open" THEN "closed" ELSE osUser
  /\ UNCHANGED <<cred, minted, ended, memberVars, level, role, lockVars,
                 backupVars, raisedAfter>>

\* ---------------------------------------------------------------------------
\* Lockdown (server/lockdown.ts): the files of LOCK_FILES move aside, the
\* office stops, a marker locks it. Unlock is a boot.

Lockdown ==
  /\ LockOps /\ ~Locked /\ ~lockedOnce
  /\ cred' = [k \in Kinds |-> IF k \in LockKinds /\ cred[k] = "live"
                              THEN "ended" ELSE cred[k]]
  /\ ended' = ended \cup {k \in LockKinds : cred[k] = "live"}
  /\ IF RootInstall THEN rootMark' = TRUE /\ stateMark' = stateMark
                    ELSE stateMark' = TRUE /\ rootMark' = rootMark
  /\ lockedOnce' = TRUE /\ beforeLock' = minted
  /\ UNCHANGED <<minted, memberVars, agentVars, backupVars, raisedAfter>>

Unlock ==
  /\ LockOps /\ Locked
  /\ stateMark' = FALSE /\ rootMark' = FALSE
  /\ UNCHANGED <<cred, minted, ended, memberVars, agentVars, lockedOnce,
                 beforeLock, backupVars, raisedAfter>>

\* ---------------------------------------------------------------------------
\* The backup (server/backup.ts): at a slot or at a boot catch-up, so at any
\* step of a running office. It copies the state root without
\* BACKUP_EXCLUSIONS: the inBackup kinds, the member records and index, the
\* agents, member-os-users.json and the state-root marker. A locked
\* office runs no backup.

Backup ==
  /\ ~Locked /\ backups < MaxBackups
  /\ copy' = [taken |-> TRUE,
              cred |-> [k \in Kinds |-> IF Store(k) = "inBackup" THEN cred[k]
                                        ELSE "none"],
              member |-> member, level |-> level,
              role |-> role, iso |-> iso, stateMark |-> stateMark,
              rootMark |-> rootMark, onPurpose |-> onPurpose]
  /\ backups' = backups + 1
  /\ UNCHANGED <<cred, minted, ended, memberVars, agentVars, lockVars, restores,
                 pre, raisedAfter>>

\* The restore, as the runbook: stop the office (memory goes), move the state
\* root aside (the excluded files go), copy the copy in, start (the boot).
\* The copy holds RESTORED-FROM-BACKUP, so the boot first ends every sign-in
\* of the copy (RestoredBootKinds), before the lock gate. The boot mints the agent's token again from the restored level (a new
\* name), and runs the agent as member-os-users.json and passwd say: an
\* isolated entry whose OS user is closed or missing has no runner, so its
\* agents run nothing (fail closed). The restore goes onto the same box
\* (passwd and the root marker as they are) or onto a new box (runbook
\* "Restoring onto a new box": no member OS user, no root marker; the box
\* was not locked before the restore).
RestoreOnto(newBox) ==
  LET box == IF newBox THEN "none" ELSE osUser IN
  /\ copy.taken /\ restores < MaxRestores
  /\ cred' = [k \in Kinds |->
                IF Store(k) # "inBackup" THEN "none"
                ELSE IF k \in RestoredBootKinds /\ copy.cred[k] = "live"
                THEN "ended" ELSE copy.cred[k]]
  /\ ended' = ended \cup {k \in RestoredBootKinds : copy.cred[k] = "live"}
  /\ member' = copy.member /\ archive' = "none"
  /\ onPurpose' = copy.onPurpose
  /\ level' = copy.level /\ role' = copy.role /\ iso' = copy.iso
  /\ osUser' = box
  /\ runAs' = IF Bug("isolationNotRead") THEN "office" ELSE RunAs(copy.iso, box)
  /\ stateMark' = copy.stateMark
  /\ rootMark' = IF Bug("rootMarkerInRoot") THEN copy.rootMark
                 ELSE IF newBox THEN FALSE ELSE rootMark
  /\ restores' = restores + 1
  /\ pre' = [level |-> level, role |-> role, runAs |-> runAs, iso |-> iso,
             locked |-> Locked /\ ~newBox, rootMark |-> rootMark /\ ~newBox]
  /\ justRestored' = TRUE
  /\ UNCHANGED <<minted, deleted, beforeDel, purged, lockedOnce,
                 beforeLock, copy, backups, raisedAfter>>

Restore == \E newBox \in BOOLEAN : RestoreOnto(newBox)

Next ==
  \/ Step(\E k \in Kinds : Mint(k) \/ End(k))
  \/ Step(AdminRevoke)
  \/ Step(DeleteMember) \/ Step(MemberRestore) \/ Step(Purge)
  \/ Step(\E l \in {"chat", "standard", "privileged"} : SetLevel(l))
  \/ Step(Kill) \/ Step(Demote) \/ Step(EnableIso) \/ Step(DisableIso)
  \/ Step(Lockdown) \/ Step(Unlock)
  \/ Step(Backup)
  \/ Restore

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Properties (README "What it proves").

TypeOK ==
  /\ cred \in [Kinds -> {"none", "live", "ended"}]
  /\ member \in {"active", "removed", "purged"}
  /\ archive \in {"none", "shapes", "values"}
  /\ level \in {"killed", "chat", "standard", "privileged"}
  /\ runAs \in {"notReady", "member", "office"}
  /\ osUser \in {"none", "open", "closed"}

\* No credential that a revoke, a delete, a kill or a lock ended works again.
\* Nothing gives one back on purpose: a member gets a new one.
NoRevivedCredential ==
  \A k \in ended : Works(k) => Gap(RollbackGap(k))

\* After a delete, m works again only through an owner's restore in the app,
\* and then no credential from before the delete works and the old sign-in
\* email is gone (the email is a kind of beforeDel).
DeletedMemberStaysOut ==
  (deleted /\ Active) =>
    IF onPurpose
    THEN \A k \in beforeDel : ~Works(k)
    \* back through a copy from before the delete
    ELSE Gap("memberRollback")

\* A secret value that was deleted (alone or with its member) is never back:
\* not through a backup restore (secrets/ is not in the copy) and not
\* through a member restore (the archive keeps no value).
NoSecretValueAfterRestore ==
  ("secret" \in Kinds /\ "secret" \in ended) => cred["secret"] # "live"

\* Right after a restore, the agent's level, its manager's role and who it
\* runs as are no wider than just before it.
NoWiderAgent ==
  justRestored =>
    /\ LevelRank(level) <= LevelRank(pre.level)
       \/ (pre.level = "killed" /\ Gap("killRollback"))
       \/ (pre.level # "killed" /\ Gap("levelRollback"))
    /\ RoleRank(role) <= RoleRank(pre.role) \/ Gap("roleRollback")
    /\ \/ RunAsRank(runAs) <= RunAsRank(pre.runAs)
       \* the copy is from before the enable: it says the office user
       \/ (Gap("isolationRollback") /\ iso = "none" /\ pre.iso = "isolated")

\* A lock in force just before a restore is in force after its boot.
LockSurvivesRestore ==
  (justRestored /\ pre.locked) =>
    (Locked \/ (Gap("stateLockRollback") /\ ~pre.rootMark))

\* After a lock, no sign-in from before it works, also after the unlock.
LockEndsAll ==
  lockedOnce =>
    \A k \in (beforeLock \cap SignInKinds) \ ended : ~Works(k)

\* ---------------------------------------------------------------------------
\* Witnesses: each must be violated (check.sh), so the step is reachable.

W_Restore == restores = 0
W_RevokedThenRestored == ~(restores > 0 /\ ended # {} /\ \E k \in ended : cred[k] = "live")
W_MemberRestore == ~(deleted /\ onPurpose /\ Active)
W_RestoreThenMemberRestore == ~(restores > 0 /\ deleted /\ onPurpose /\ Active /\ copy.member = "removed")
W_PurgedRestoredAgain == ~(purged /\ Active)
W_RaiseAfterRestore == ~raisedAfter
W_LockedRestore == ~(justRestored /\ pre.locked)
W_Unlocked == ~(lockedOnce /\ ~Locked)
W_NotReadyNewBox == ~(justRestored /\ runAs = "notReady" /\ osUser = "none")
W_NotReadyClosed == ~(justRestored /\ runAs = "notReady" /\ osUser = "closed")
\* The restored boot ends a sign-in that was live in the copy.
W_RestoredBootEnds ==
  ~(justRestored /\ \E k \in RestoredBootKinds : copy.cred[k] = "live")

=============================================================================
