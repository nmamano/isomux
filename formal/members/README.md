# The members model in TLA+

`Members.tla` models an office's members, their sign-in links and the Enterprise Contract seat count: member create, delete and restore, owners made later, link mint, revoke, extend, expiry and accept, the setup claim and the legacy rows, and the serial seat chain against the seat service. TLC checks that a dead link admits nobody, that a deleted member's links stay dead, that the seat service counts this office's members once, that a member add stays within the seats it was given, and who makes an owner.

## Run it

```
formal/members/check.sh                # every model, witness, mutant and gap
formal/members/check.sh MembersSeats   # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. The whole run takes about 3 minutes with 4 workers. CI does not run it; the nightly does (formal/README.md).

## What formal/sign-in already proves

`formal/sign-in` proves that a link is secret until it leaks, against a network attacker (Tamarin), and that it works once, a newer link of the same kind ends the older one, and a member delete ends the links made before it (TLA+). A link here is a name, and who holds it is not modelled. This model adds what the sign-in model leaves out: failed writes, owners made later, the legacy and bootstrap rows, a restore that lands inside a delete, and the two auth mutex links of the delete's end (sign-in has them as one `Evict` step).

## What the model holds

- **Members.** A member is a record with a role (owner or member), or no record. A deleted member goes to Removed members with its role; a restore brings back the same id with that role. A member with a live browser session is signed in. Agents and pending sign-ins are not apart: an agent never counts, and a member who never signed in counts as any member.
- **Links.** A row has its member, its kind (`owner` or `self`), the role at mint and a state (live, expired, consumed). Who made a row is not modelled: the server also ends the unused links that a member made for others, at a delete, a demotion and an admin revoke, which only takes steps away. Email and confirm links are `formal/sign-in/email.spthy`'s. The ghost `dead` holds the rows a revoke, a newer mint or an accept ended.
- **The seat box.** Off, on with no secret accepted yet (locked), or on with a secret of one account. The secret file can go. The old secrets the office keeps to send 0 again (`leaving`). The seat chain is a queue: each item runs after the one before it ends.
- **Microtasks.** A chain item that makes no call now runs in microtasks only, before any other request, timer or answer can land (`FastHead`): a takeSeat that has not sent its call (it reads the count at once), a release, check-in or uncheck with no connected secret (a check-in also with no kept old secret), setEnabled(true), and a paste while the box is off. Every step that is not a chain step waits for such an item.
- **The seat service** (`recordSeats` in control-plane/enterprise.ts). For each account: this office's count (or no row), N, and the other offices' members. An add (add=true) is refused when the other offices plus the count sent pass N, and then nothing is written. A check-in, a release, a paste and an uncheck (add=false) are never refused for the count: they record it and raise N when it is over. A call can be unreachable (`outage`) or refused for its secret, a missing contract or a rate limit (`refusals`). IT can change N, the other offices can change, and IT can remove the office.

| Action                                                                     | Copies                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Mint`                                                                     | `invites.mint` and `invites.mintRecovery` (an owner's session, `callerLive`), `invites.mintSelf` (the caller's own record), the admin socket's sign-in link (while an owner exists; an owner's link lasts 15 minutes and cannot be extended). Turning on outside access (`applyAccessSettings`) mints a self link like `mintSelf`. A mint drops the member's older unconsumed rows of the same kind (`mintInvite`).                                                                  |
| `Revoke`                                                                   | `invites.revoke`: an owner any row, a member its own; the row and the older unconsumed rows of its kind go (`revokeInviteByPrefix`).                                                                                                                                                                                                                                                                                                                                                 |
| `Extend`                                                                   | `invites.extend` (`extendRefusal`): an expired owner-kind row, not short, of a live member, with no newer row of its kind.                                                                                                                                                                                                                                                                                                                                                           |
| `Expire`, `Accept`                                                         | the row's time runs out; `acceptInvite` (its checks in `acceptRow`) on a sign-in link in one auth mutex link: live, its member's record exists, the role at mint is the live role.                                                                                                                                                                                                                                                                                                   |
| `SignOut`, `AdminRevoke`                                                   | a sign-out (refused for the last signed-in owner); the admin socket's revoke (`revokeSignIns`: sessions and unused links).                                                                                                                                                                                                                                                                                                                                                           |
| `Promote`, `Demote`                                                        | `users.update` with a role: a human owner's session, check and write in one step; a demote keeps an owner record and a signed-in owner.                                                                                                                                                                                                                                                                                                                                              |
| `Claim`, `Bootstrap`                                                       | `claimOwnership` and a bootstrap row's accept: only with no owner. Neither takes a seat.                                                                                                                                                                                                                                                                                                                                                                                             |
| `Create`, `Restore`, `RestoreGo`, `AcceptLegacy`                           | `users.create`, `users.restore` and the accept of a legacy new-member row (its seat gate in auth-middleware.ts): authorized, then `takeSeat`. A create and a restore authorize the caller again in its add; a refusal is a failed add. `users.restore` first awaits `revokeApiTokensOfUser`, which waits on the API token lock that a token's message send holds across its send, then `revokeInvitesForUser`; a failed links write ends the restore (`RestoreGo` ends both awaits). |
| `SeatNoCall`, `SeatSend`, `SeatAnswer`                                     | `takeSeat` at the head of the chain: no call when the box is off (add), locked (refused) or has lost its secret file (add); else add=true with the count read when the call goes out, plus 1; on ok or unreachable the add runs, on a refusal it does not. A failed add enqueues a release.                                                                                                                                                                                          |
| `Delete`, `DeleteRemove`, `DeleteSecrets`, `DeleteEvict`, `DeleteLinks`    | `users.delete`: authorize, the awaits before the removal, then in one auth mutex link the route's check again, the lockout checks and the record (archived), the release enqueued in the same tick, the `secretsChanged` await, `evictSessionsForUserId`, `revokeInvitesForUser`. With `writeFails`, that last write and the restore's can fail: the rows stay and it throws.                                                                                                        |
| `ReleaseItem`, `CheckInItem`, `PasteItem`, `OnItem`, `OffItem`, `Settings` | `release`; `checkIn` (first a call with 0 for each kept old secret, then the release call); `pasteSecret` (after an ok, a call with 0 on the secret it replaces); `setEnabled(true)`; `setEnabled(false)` (a call with 0 when it has a secret, then the box is off). A call with 0 that gets no answer or a rate limit keeps the old secret (`leaving`) for the next check-in. An owner's session enqueues the Settings items.                                                       |
| `Env`                                                                      | the other offices, N, IT's remove, the hourly check-in, a lost secret file.                                                                                                                                                                                                                                                                                                                                                                                                          |

## Properties

- `NoDeadLinkAdmits`: a revoked, replaced or used link admits nobody, nor a link whose member is gone or whose role changed since the mint.
- `DeletedLinkDead`: a link minted before a member's delete never admits after it, also after a restore.
- `CountedOnce`: with nothing in the chain, the box on with its secret and the last call ok, the account counts this office's members once. Excused only: an add or a release that ran with no secret file since the last ok call, and IT's remove of the office since then. An outage is no excuse: its call was not ok.
- `CountedOnceOff`: no other account, and no account while the box is off, keeps a count of this office, unless the office keeps that account's old secret to send 0 again.
- `LeavingOnlyOld`: the office keeps an old secret to send 0 only for an account it no longer uses.
- `NoAddPastSeats`: an add after an ok add=true call leaves the office with at most the members that call sent.
- `OwnerByRules`: an owner record is made only by the setup claim or a bootstrap row in an office with no owner, a legacy owner row (an owner made it before task ec1724a8), a promote by an owner's session, or a create or restore by a caller that is an owner's session at the write. An owner's agent or API token creates members only.
- `AddByLiveCaller`, `RemoveByLiveCaller`: a create, a restore or a delete writes only for a caller its route admits at the write. `CreateByLiveCaller` is the same for a create alone.
- `BoxOnHasOwner`: the box is on only while the office has an owner, so the claim and the bootstrap row, which take no seat, never run with it on.

Each forbidden event carries its cause, and a gap excuses only its own cause.

## Models

| Model              | What differs                                                                                                                                                                                                            | States    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `MembersLinks`     | an owner and a member, both signed in; links of both kinds, sign-out, admin revoke, promote and demote; box off                                                                                                         | 275,458   |
| `MembersDelete`    | the member's links across its delete and restore; the link write of either may fail; box off                                                                                                                            | 149,503   |
| `MembersSeats`     | box on: creates, deletes and restores against the seat service with outages, refusals, the other offices, N, IT's remove, check-ins and a lost secret file; 3 requests, 3 queued calls                                  | 1,193,557 |
| `MembersBox`       | box on, two accounts: Settings on, off and paste, with failed and refused calls, a lost secret file and the retries of an old secret                                                                                    | 476,125   |
| `MembersOwners`    | two signed-in owners and a removed owner, box on: a create, restore or delete waits while its caller is demoted, deleted or signed out                                                                                  | 40,132    |
| `MembersOwnersOff` | the same with the box off, deletes and the box's Settings items but no account: a create has no window, even with no check at the write (`CreateByLiveCaller`, `staleCaller` put back); a restore and a delete have one | 41,430    |
| `MembersLegacy`    | no owner at Init: the setup claim, a bootstrap row and a legacy new-member row; then the box on and a paste                                                                                                             | 222,242   |

Each model is bounded by `MaxSteps` (9 to 12 steps).

An owner never deletes their own record: the route refuses it (`userDeleteNotSelfOwner`), so a self-delete in the model is a member's.

## Findings

Each gap is a `KnownGaps` tag; the base models excuse all of them, and `check.sh` shows each one breaks its property once its excuse goes.

- `secretFileLost`, `oldSecretRefused` (task a252fbca): an uncheck or a paste of another account's secret leaves the office's count on the old account when the secret file is gone (nothing to send with) or the account refuses the old secret (IT made a new one). IT removes the office on the account page. `CountedOnceOff`.

What holds: a revoked, replaced or used link admits nobody; a link made before a member's delete stays dead after a restore, also when the delete's link write failed or the restore landed inside the delete; with the office connected, the seat service counts its members once, also across creates, deletes, restores, failed adds, outages and check-ins; an add never passes the members its ok seat call sent; the box is on only with an owner, so the claim and the bootstrap row never skip a seat; an owner's agent or token never makes an owner; a create, a restore or a delete writes only for a caller its route admits at the write.

## Witnesses, mutants and gaps

Every branch of the model has a witness, a model in which it runs (`check.sh`). Each mutant puts a defect back, and its property must catch it. Each gap runs its model with that gap no longer excused, and its property must break, so no excuse is dead.

## What the model leaves out

- The network attacker, link secrecy, email links, email codes and the confirm link: `formal/sign-in`.
- A backup restore: `formal/backup-restore`. API tokens: `formal/api-tokens`.
- Company sign-in: `formal/company-sign-in`. It refuses more links, and an owner whom it keeps out does not count as one who can come in. It also makes members, through the same `takeSeat`. Its owners group makes and ends owners at a check or a sign-in: `OwnerByRules` does not cover that.
- The gate of a member whose removal runs (`server/member-removal.ts`): `formal/lifecycle/Removal.tla`. It only refuses more.
- The message lock of a box that is on with no secret accepted (the `officeNotEnterpriseLocked` precondition).
- The license rule of COMMERCIAL-LICENSE.md (an organization of at most 10 people may use Isomux without a commercial license). It counts people in the organization, which the office cannot know; no code checks it. The only member count the code keeps is the seat count.
- The peek of the accept page (`inviteCreatesMember` outside the mutex): `acceptRow` checks again inside it.
- A second office: the other offices of an account are a number that changes.
- That a kept old secret is sent again in the end: a liveness property. A witness shows the retry's ok branch runs.
- The loss of the file of old secrets, and the office id it keeps (the model has one office).
