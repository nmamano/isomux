# The backup and restore model in TLA+

`BackupRestore.tla` models what a daily backup copy holds, a restore as the runbook does it, and what a restore brings back that a revoke, a delete, a kill, a lock or a lower access level ended. Sources: `server/backup.ts` and `server/backup-exclusions.ts` (what a copy holds), `internal-docs/backup-restore.md` (the restore), `server/office-users-routes.ts` and `server/removed-members.ts` (member delete, restore and purge), `server/lockdown.ts` (the lock), `server/restored-copy.ts` (the first boot of a restored copy), `docs/data-retention.md` and section 8.2 of `docs/security-audit.md`.

## Run it

```
formal/backup-restore/check.sh            # every model, witness, mutant and gap
formal/backup-restore/check.sh BRMember   # one model
```

It needs java 11 or newer. The whole run (7 models, 15 witnesses, 12 mutants, 7 gap runs) takes about 2 minutes with 2 TLC workers; each model has fewer than 100,000 distinct states.

## The model

- **One member and its credentials.** The member m has one credential of each kind: a session, a sign-in link, an API token, a sign-in email (whoever holds its mailbox can sign in), a paired browser, a paired computer, an app session, a secret, an agent token and a pairing code. A credential is minted at most once: a new one is a new name, and the properties are about the old one. The owner only acts: it is never deleted, revoked or demoted.
- **The holder keeps every credential.** m's browser, device and apps, and whoever a credential leaked to, keep it forever. So a credential works whenever the server takes it: its record is live, m is active, and the office is not locked. An app session also needs the office session that made it (`validateAppSession` revalidates it).
- **Where each kind lives** (`KIND_STORE`, checked against the code by `conformance.test.ts`):
  - in the copy: sessions, links, API tokens (hashes), sign-in emails, paired browsers and computers, app sessions; also the member records and roles, the removed members' index, the agents with their access level, `member-os-users.json` and the state-root lock marker;
  - not in the copy (`BACKUP_EXCLUSIONS`): the secret store with its placeholder key, the removed members' archive, MCP server registrations, webhook secrets, Web Push devices, WhatsApp, Discord, Telegram and Gmail, managed variables, backend sign-ins (OpenCode's are taken out of the copy of its database), the client secret and the refresh tokens of company sign-in;
  - in memory only: agent tokens (`server/identity/tokens.ts`) and pairing codes (`server/device-pairing.ts`).
- **A backup** can run at any step of a running office (a slot or a catch-up at boot), never while it is locked. One copy per behaviour is enough: copy, change, restore.
- **A restore** is one step, as the runbook does it: stop the office (what is in memory goes), move the whole state root aside (what the copy leaves out goes), copy the copy in, start. It goes onto the same box, or onto a new box (no member OS user, no root marker). The copy holds `RESTORED-FROM-BACKUP`, so the boot first moves `LOCK_FILES` aside, as a lock does, before the lock gate. The boot mints each agent's token again from the restored level (a new name), and runs the agent as `member-os-users.json` and the box's users say: an isolated member whose OS user is closed or missing has no runner, so their agents run nothing (fail closed).
- **Member delete** is one step here, with what each part ends: the secrets, sign-ins and API tokens, the devices with the record, the sessions, the links and the email. `formal/sign-in` proves the interleavings of its parts. The archive keeps the variables and the secret names without values. **Member restore** (in the app) puts back the record, the variables and the secret names; no credential and no value. **Purge** drops the index entry and the archive.
- **Admin revoke** ends the sessions, links, the sign-in email, paired devices and codes in one step. **End** ends one credential: a sign-out, a token revoke, a device unpair, a secret delete, a code that expires or is used, an agent token revoked at a kill.
- **The agent** of m has a level (killed < chat < standard < privileged), its manager's role, and an OS user (none, open, or closed). A raise is on purpose; a kill, a lower level, a demotion and an enable of the OS user narrow it. Disable expires the account and stops its runner, and the user stays (closed); an enable reopens it.
- **Lockdown** moves `LOCK_FILES` aside and stops the office, and writes the root marker (`/etc/isomux/lockdown`, a root install) or the state-root marker. Unlock is a boot. The lock keeps the sign-in emails on purpose (members sign in again by mail), so `LockEndsAll` leaves the email out.

### Assumptions

- State outside the state root is not in a copy, and a restore does not touch it: the box's OS users, the root lock marker, browser cookies and device-side credentials, and `~/.claude`.
- The restore follows the runbook: the whole state root aside, no merge. A copy laid over a live state root is not modelled.
- The copy is from a release with today's exclusions. A copy from an older release may still hold credentials (the runbook says so); the `backupSecrets` mutant is that case, and the properties catch it. A copy without the marker (a `.tar.gz` copy or an older release) gets it by hand in the runbook; the `noRestoredBoot` mutant is a restore without it.
- A restore also brings back, and starts again, what the model leaves out: schedules and apps deleted or stopped after the copy (the boot writes each app's launcher again from its record, mints app tokens again, and restarts the apps that ran in the copy, or on a new box those whose record says they should run, and those that failed for want of a launcher), webhook rows (dead until an owner gives each hook a new secret, which then also revives a hook that was deleted), and room membership.

## What it proves

| Property                    | Claim                                                                                                                                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NoRevivedCredential`       | No credential that a revoke, a delete, a kill or a lock ended works again. Holds for every kind but the sign-in email (gap below).                                                                                       |
| `DeletedMemberStaysOut`     | After a delete, m works again only through an owner's restore in the app, and then no credential from before the delete works and the old sign-in email is gone. A copy from before the delete breaks it (gap below).    |
| `NoSecretValueAfterRestore` | A deleted secret value is never back, for two reasons: `secrets/` is not in the copy (`BRCredsA`, `BRCredsB`: the `backupSecrets` mutant), and the archive keeps no value (`BRMember`: the `archiveKeepsValues` mutant). |
| `NoWiderAgent`              | Right after a restore, the agent's level, its manager's role and who it runs as are no wider than just before it. Breaks for each change after the copy (gaps below); an OS user that is gone fails closed.              |
| `LockSurvivesRestore`       | A lock in force just before a restore is in force after it. Holds for the root marker; breaks for the state-root marker (gap below).                                                                                     |
| `LockEndsAll`               | After a lock, no sign-in from before it works, also after the unlock (task f9e16036 put the paired computers in `LOCK_FILES`).                                                                                           |

Results:

- **The first boot of a restored copy ends every sign-in** of the copy: sessions, links, API tokens, paired browsers and computers, and with the sessions the app sessions (task 1c450da4).
- **A restore still brings back what else was ended after the copy.** The sign-in email (an admin revoke of a member whose mailbox leaked is undone; `emailRollback`), a deleted member (`memberRollback`), and a kill, a lower level, a demotion and an OS user enable (`killRollback`, `levelRollback`, `roleRollback`, `isolationRollback`: the agent then runs as the office user). The copy has no mail account, so mail sign-in waits until an owner enters it again; the runbook says to redo these before that.
- **A lock without root does not survive a restore** of a copy from before it (`stateLockRollback`): the copy has no state-root marker. The root marker of a root install is outside the state root and holds on the same box; a new box has none. Same task.
- **Accepted: a purged member can come back.** A copy taken while m was removed holds the index entry; after a purge, a restore of that copy lets an owner restore m again (`W_PurgedRestoredAgain`): the record and role, no credential. A restore rolls the office back to the copy by design, and the member restored in the app gets no session, link, key or pairing, so they cannot act; an owner removes them again.
- **What holds:** a deleted secret value never comes back; agent tokens and pairing codes never survive a restore; a member restored in the app gets no credential back, also after a backup restore; an isolated member runs nothing after a restore when their OS user is missing (a new box) or closed (disabled after the copy, on the same box: disable stopped the runner and expired the account, and the boot starts no runner; an owner runs enable again to reopen it).

## Checks

- **Witnesses** (each must be violated, so its step happens): `W_Restore`, `W_RevokedThenRestored`, `W_MemberRestore`, `W_RestoreThenMemberRestore`, `W_PurgedRestoredAgain`, `W_RaiseAfterRestore`, `W_NotReadyNewBox`, `W_NotReadyClosed`, `W_LockedRestore` (both lock kinds), `W_Unlocked`, `W_RestoredBootEnds`.
- **Mutants** (a defect put back; the property must catch it): `backupSecrets` (the secret store in the copy), `agentTokenOnDisk`, `codeOnDisk`, `deleteKeepsTokens` (a delete without `revokeApiTokensOfUser`), `archiveKeepsValues`, `rootMarkerInRoot`, `isolationNotRead` (the boot runs every agent as the office user), `computerNotLocked` (the lock leaves `computers.json`, as before task f9e16036), `noRestoredBoot` (the boot of a restored copy keeps its sign-ins, as before task 1c450da4).
- **Gaps**: each known gap left out of `KnownGaps` must still break its property, so a fix that lands while the gap is still declared turns the run red.

Each gap excuses only its own case: `isolationRollback` only when the copy says the office user, `stateLockRollback` only without a root marker, `memberRollback` only when no owner restored m. So the mutants still die with every gap declared.

## Not modelled

Company sign-in: the copy holds who is connected (`company-sign-in/links.json`), so a restore of an older copy brings back a connection that a revoke ended, as with the sign-in email; `formal/company-sign-in` owns it (the step `backupRestored`). A lock and the first boot of a restored copy move its client secret and refresh tokens aside. The privacy of a copy (who can read it), the office move, a full erase, `.tar.gz` copies (same content as a folder copy), a Hosted rebuild, and the interleavings inside a delete or a revoke (`formal/sign-in`).
