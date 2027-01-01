# The sign-in model in Tamarin and TLA+

The sign-in model shows how an Isomux office signs people and devices in: sign-in links, email sign-in with its code, the confirm link, sessions, member delete and restore, admin revoke, agents, the offered office tab, and the pairing codes of the browser extension and the computer companion. Tamarin checks the claims that need an attacker who reads, replays and forges every message on the network: no takeover of a session or a device, and what an admin revoke ends. TLC checks the claims that restate the server's checks, on TLA+ copies of the same rules. The rules copy the server's checks; each rule's comment names the function or route it copies. A small spec of its own, `MadeByOwner.tla`, checks what an owner made before they lost the role or were signed out: links for other members and an office move. Another, `RestoredSessions.tla`, checks that no session from before a member removal works after a restore. A third, `AfterSignOut.tla`, checks that an admin revoke ends the member's notification devices, page webhook and chat bridges, and that a removal ends their schedule run in flight.

A lemma stays in Tamarin only when its claim needs the attacker's message deduction (a `K()` fact) or a proof for any number of sessions, or when a kept lemma needs it (a witness that its premise can happen). The comment line `// Tamarin:` above each lemma gives that reason.

## Run it

```
formal/sign-in/check.sh                 # both theories, then every TLC model, witness and mutant
formal/sign-in/check.sh core.spthy      # one theory
formal/sign-in/check.sh tlc             # every TLC model, witness and mutant
formal/sign-in/check.sh SignInLinks     # one TLC model (a .cfg name)
```

Tamarin needs Tamarin 1.12 and Maude 3.5 on the PATH (on Linux x86-64 without them, `check.sh` fetches both once, pinned by sha256), and about 8 GB of memory. `check.sh` proves each lemma alone and compares the verdict with the `// expect:` comment above the lemma (a lemma with a stored trace: see "Stored traces"). A time-out, a Tamarin error or a wellformedness warning fails the run. `LEMMA_TIMEOUT` sets the seconds per lemma (default 1500: on a busy machine some lemmas take more than 10 minutes). `TAMARIN_RTS` sets the threads and the heap (default `-N8 -M6g`): without a heap cap the prover can take all memory. TLC needs Java 11 or newer; `check.sh` fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. Last full run (4 threads, busy machine): Tamarin about 28 minutes, TLC about 12 minutes. There is no conformance test: the rules copy checks, not values (a lifetime is an `Expire` step, not a number). The manifest (`sources.json`) lists the functions the rules copy; CI fails when one is renamed or removed, and the nightly files a task when one changes.

## The two Tamarin theories

One theory with every rule does not terminate, so the model has two:

- `core.spthy`: links, sessions, the setup claim, member delete and restore, admin revoke, agents, the offered office tab, pairing codes and devices. Email sign-in is abstract here: `EmailSignIn` gives the mailbox holder a session, and `MailboxSignIn` gives the attacker one.
- `email.spthy`: the email wall with its code, the confirm link, address changes and links bound to an address. It has no delete, restore, revoke, expiry, agents or devices.

Both theories use the same action labels, listed at the top of each file.

### What core assumes from email

`MailboxSignIn(s, m)` can happen at any time, for any member. That gives the attacker more than email.spthy allows. Each core lemma that needs the escape names it: `MemberEscape(m)` and `OwnerEscape()` include `MailboxSignIn`. email.spthy's `no_takeover_session` proves when the attacker gets a session through email: only through the mailbox of an address an owner set on the member, a leaked link or cookie, or an owner's escape. So a core lemma that holds with `MailboxSignIn` as an escape holds for the real email sign-in, with "an owner set an address on m whose mailbox the attacker holds" in place of `MailboxSignIn(s, m)`. Lemma 9 (no device takeover) holds for email sign-in only through this argument. `SignInCore.tla` has the same abstract email sign-in (any member's session at any time, in a browser or not), so the argument holds there too: claims 5 (delete) and 10 (pairing binds the minter) are checked only in `SignInCore.tla`, and `SignInEmail.tla` has no delete.

## The Tamarin model

- **Secrets.** Link tokens, session ids, pairing codes and device credentials are fresh names. The server keeps only their hash `h(x)`, and `DiskRead` rules give the attacker every stored hash.
- **Server state.** A persistent fact for what the code keeps, a linear `Row` for a link row (an accept spends it). A pairing code is persistent, and the `code_unspent` restriction makes it single use. The code's checks are guard actions (`Live`, `Held`, `Current`, `CodeHeld`, ...) with a restriction each. No rule consumes and re-creates a state fact: Tamarin cannot close that loop.
- **Time.** There is no clock. `Expire` and `ExpireCode` are steps that can happen at any time, and `Extend` brings an expired owner link back (`extendRefusal`).
- **Members.** Delete is two steps, in the code's order, each one a separate mutex section: `DeleteUser` (the paired devices and their codes, then the record, in one synchronous block) and `Evict` (sessions, then links). `Restore` brings the member back with the same id. Nothing compares versions of a member: what a delete does not remove still works after a restore.
- **Admin revoke** is one step, `Revoke`, as `revokeSignIns` runs it in one mutex section: the sessions, the unused links, and the paired devices with their pending codes. The server also ends the unused links that the member made for others and the office move that they began (`MadeByOwner.tla`), which only takes traces away here. It also removes the sign-in email, which the model leaves out: core counts a mailbox sign-in as an escape. The notification devices, the page webhook and the chat bridges, which the server ends in the same section, are in `AfterSignOut.tla`: they sign nobody in.
- **Requests.** A request acts with the session it came with, and the rule that acts checks the session there (`UseSession`). A request can finish after an admin revoke or a delete that started once it was authorized; the link and code mints check the caller's session again at the mint (`mintInvite`, `callerLive`), so the check at the act is the code's. Each acting rule has a browser form (the member's human) and an attacker form (a session it knows).
- **Channels.** A link reaches the member's human out of band, and mail reaches the mailbox of its address. `LeakLink`, `LeakCookie`, `LeakCode` and `CompromiseMailbox` give each one to the attacker. The session cookie is HttpOnly: only `LeakCookie` gives it out.
- **Browsers.** A browser signed in as a member holds that member's session. It accepts a link only of that member (the conflict page). A confirm link in a browser signed in as its member confirms the address and makes no session.
- **Agents.** An agent acts for its manager. Its only reach here is `device:manage` (an agent mints a pairing code for its manager). An agent made through the attacker's session is the attacker's. An agent that drives a tab its member offered on the office acts with that browser's session (security audit 6.5); with "All agents", agents of every member can. The model gives the attacker that drives the tab the session itself: every use of a session checks it, so the attacker can do no more with it than with the tab while the session lives.
- **Email.** An address has versions: each change makes a new one, so a link bound to an old version is dead even when the address comes back. Only an owner sets an address.

### Simplifications in email.spthy

Each one keeps every attack of the code:

- **Owner moves are free.** `SetEmail*` and `RemoveEmail` need no owner session: any owner does them at any time. That allows more traces than the code, so a lemma that holds here also holds for the code. "A member cannot set their own address" holds by the shape of the rules (only owner rules set an address), not by a lemma. `MintOwnerLink` keeps its owner session.
- **No accept in a signed-in browser.** Such an accept has the same effect as the accept in a signed-out browser, and the TLA+ specs check the member check (claim 11).
- **Accepts by kind.** `AcceptUnbound`, `AcceptBound` and `AcceptConfirming` (each with a twin for the attacker's browser), and `ConfirmOnly`. A restriction keeps the code's check for each kind.
- **The wall is two steps**, `WallRequest` and then the mint, so other steps can come between them. The request gives a fresh pending value to the browser that asked (`WallRequestBrowser`) or to the attacker (`WallRequestAdv`), and the mint binds the row's code to it.
- **The email code** is `code(t)`, a one-way function of the wall row's token, as the server derives it (`emailCodeOf`). The mail carries only `code(t)`; the token never leaves the server, and the link accepts refuse a wall row (`link_kind`). A code accept needs the pending value of the binding and the code (`CodeBound`, `CodeConfirming` and their attacker twins), and is an accept of the row (`acceptRow`), so it spends it.
- **The owner's invite mail** carries no secret (the office address only), so it has no rule. An owner link bound to an address comes only from a release before that mail; the bound owner cases of the accept rules only add traces. The binding and the code hash are in server memory only: no `Disk` rule reads them, and a restart ends them (no rule needs a restart: it only removes traces). The 10^10 guess space and the 5 wrong tries per code are outside the symbolic model, where the attacker never guesses a fresh value.

## The TLA+ specs

This section is about the first two specs. [MadeByOwner](#what-an-owner-made), [RestoredSessions](#sessions-across-a-restore) and [AfterSignOut](#what-a-sign-out-and-a-removal-end) are about the others.

`SignInCore.tla` copies the rules of core.spthy, `SignInEmail.tla` those of email.spthy, without the attacker's knowledge: anyone can use any link, code, session or credential at any time (an accept with no browser, a redeem with no device, the mailbox sign-in). That only adds traces. The rules that only give the attacker something (the leaks, a mailbox or agent compromise, the disk reads, the offered tab) are left out.

- **Server state is the code's data**: link rows (a mint drops the member's older rows of the kind, an accept spends the row), pairing codes (one per member per store), sessions, device credentials, the member record, and the browser's cookie. Each claim reads ghost state that the steps set from their own values, never from that server state. A forbidden step adds its claim's tag to `bad`, and each claim checks that its tag is not there.
- **Email addresses.** A row carries its address (`addressStillHeld` compares it), and each address change drops the member's rows bound to an address (`revokeAddressBoundInvites`). Together they do what email.spthy's address versions do. The address check at the accept is a second layer: with the drop alone, `AddressBound` still holds.
- **Browsers.** A browser keeps one member, as in core.spthy. In `SignInEmail.tla` an accept in a signed-in browser replaces its cookie (email.spthy has no such accept), so the two browser claims there read "while the browser's current session is not revoked".

| Model           | What it runs                                                                                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `SignInLinks`   | links (mint, expiry, extension, accept in browsers), the setup claim, email sign-in, member delete and restore, revokes                      |
| `SignInDevices` | agents, pairing codes and devices, email sign-in, member delete and restore, revokes                                                         |
| `SignInEmail`   | address changes and removal, the confirm link, the wall and its code, owner links, accepts in browsers and confirm-only, a revoke, a restart |

Each model of these two specs has one owner and one member, and up to 8 steps. Each claim is about one or two links, codes or sessions of one member, and a mutant shows that the bound reaches each violation. A witness is a list of step tags that a run must meet in order (`Watch`): one for each step branch, and one for each `exec_*` lemma that moved here, with the conditions of its formula. A mutant puts a defect of the server state back (`Bugs`); each claim has at least one.

### What an owner made

`MadeByOwner.tla` has one owner O, a second owner P and the admin socket. O makes links that sign in as other members and begins an office move (a code, then the paired new office). A copy of the office uses the same code, state and checks, so "move" here means both. Three events end both: O is deleted, O becomes a member, or the admin socket signs O out (`POST /admin/revoke`). There is no step bound: the state space is finite, with two links and one open move.

- **Requests are two steps**, the authorization and the write, so an event can come between them.
- **Two writes of an event can fail**, the links and the end of the move, and the server can restart at any step: a link row that is gone from memory only comes back from the file. The sessions write needs no failure here: O can sign in at any time while they have a record, so a session that a restart brings back adds nothing.
- **A delete is two steps**, as in the code: the record and the move in one mutex section, then the sessions and the links. A restore can come between them. In the code the sessions and the links are two mutex sections, and here they are one step. With the sessions gone and the links still there, the state is that of a failed links write. A failed write of the sessions is in `RestoredSessions.tla`.
- **With the role back, a request whose session is live is an owner's.** O can ask for a link, lose the role, get it back and then get the link: that link works. A request whose own session ended never counts as one.
- **The revoke says what it did not save.** The claims do not hold for a part that its answer reported as not saved.

A mutant leaves out one guard of the server (`Bugs`). `check.sh` also runs each event alone, for the links and for the move, with every guard left out (`noGuards-*`): each one reaches the violation. A witness here is an invariant `W_*` that TLC must report as violated.

### Sessions across a restore

`RestoredSessions.tla` has the sessions of one member, in memory and in `sessions.json`, across removals, restores and restarts. The state space is finite, with three sessions and no step bound.

- **The write can fail** at the removal and at the restore. A removal goes on without it; a restore is refused.
- **A restart can come at any step**, also between the record and the end of the sessions.
- **A cookie used with no record** drops its session from memory only (`validateByHash`), so the file can hold a session that neither the memory nor the mark of `saveEnds` shows. The restore therefore always writes the file (`endSessionsForRestore`); the mutant `always` leaves that out.

The mutants (`Bugs`) and the `W_*` witnesses work as in `MadeByOwner.tla`.

### What a sign-out and a removal end

`AfterSignOut.tla` has one member and two events. The emergency sign-out (`POST /admin/revoke`) ends three kinds of connection (`Ways`): where the member's pages go (`push`), their bots (`bot`) and their WhatsApp link (`wa`). The removal part has only a schedule and its run. The state space is finite, with three connections and no step bound.

- **A connect is two steps**, the authorization and the write after a wait (the app's answer, a download), so a sign-out can come between them.
- **Each write of a sign-out can fail**, and a restart can come at any step. The answer reports what was not saved, and the claims do not hold for that part.
- **The WhatsApp child ends after the sign-out**: it logs out, and then its folder goes. The member can sign in and link again before that.
- **A removal ends the runs twice**: when the schedules turn off, and when they pass to the heir. An owner can start a run in between.
- **One kind at a time.** `push` stands for the device store or the page webhook, `bot` for Telegram, Discord or a Gmail mailbox.

The mutants (`Bugs`) and the `W_*` witnesses work as in `MadeByOwner.tla`. The mutants `end`, `inFlight` and `report` run for each way alone.

## What it proves

The numbers are the lemma numbers in the theories; a TLA+ claim keeps the name of its lemma in its comment. Claims 1-4, 10 and 11 restate a guard almost one for one: they show that every path checks it, not that the guard is right. The content is in 5 and 6/7 (TLA+), where several checks combine, and in 8, 9 and 12 (Tamarin).

| Lemma                                                                   | Tool                       | Claim                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 `link_single_use`, `confirm_single_use`                               | TLA+, both specs           | Each link works once, also across the accept and confirm-only paths, and a wall code works once.                                                                                                                                      |
| 2 `code_single_use`                                                     | TLA+, core                 | Each pairing code works once.                                                                                                                                                                                                         |
| 3 `replaced_link_dead`                                                  | TLA+, both specs           | A newer link of the same kind ends the older one, also after an extension.                                                                                                                                                            |
| 4 `replaced_code_dead`                                                  | TLA+, core                 | A newer code of the same store ends the older one.                                                                                                                                                                                    |
| 5 `deleted_*`                                                           | TLA+, core                 | After a member delete, sessions, links, codes and devices made before the record went never work again, also after a restore.                                                                                                         |
| 6 `address_*`, `confirm_current_address`, `email_link_matchable`        | TLA+, email                | A link or code bound to an address works only while its member holds that address. An address change kills it, also when the address comes back. A wall code signs in only while the wall would match the address.                    |
| 7 `confirm_needs_mailbox`, `mailed_link_secret`, `wall_link_secret`     | TLA+ and Tamarin, email    | A confirmation needs a link or code mailed to that address (TLA+), and only that mailbox gets it (Tamarin): together, a confirmation needs the mailbox. A wall row's token never reaches the attacker (Tamarin).                      |
| 8 `no_takeover_session`                                                 | Tamarin, both theories     | The attacker knows a session of a member only through a leaked link or cookie of that member, a mailbox of an address an owner set on it, an agent on a tab it offered, or the same for an owner.                                     |
| 9 `no_takeover_device`                                                  | Tamarin, core              | The attacker holds a device of a member only through the code, an agent of the member, or one of the escapes of 8.                                                                                                                    |
| 10 `pairing_binds_minter`, `honest_device_paired_to_minter`             | TLA+, core                 | A pairing binds a device only to the member the code was minted for.                                                                                                                                                                  |
| 11 `no_session_swap`, `confirm_in_signed_in_browser_only_confirms`      | TLA+, both specs           | A browser signed in as one member never accepts another member's link or code while its session lives, and with its member's confirm link it only confirms.                                                                           |
| 14 `code_in_asking_browser`, `code_after_restart`, `wall_row_code_only` | TLA+, email                | A wall row signs in only through its code, never as a link; the code signs in only the browser that asked for it, and only while the server that minted it runs.                                                                      |
| 12 `revoke_*`                                                           | Tamarin, core              | After an admin revoke of m, the attacker holds a session or a device of m only through a new escape after the revoke, an agent of m, or a session of another owner.                                                                   |
| 13 `exec_*`                                                             | TLA+, and Tamarin for five | Each honest flow can run. Tamarin keeps the flows that show a kept lemma's premise can happen: `exec_attacker_spawns_agent`, `exec_tab_mints_link`, `exec_revoke_then_sign_in`, `exec_revoke_then_pair` and `exec_wall_code_sign_in`. |

`RestoredSessions.tla` has one claim (TLA+): a session from before a member removal signs nobody in after the restore, also after a restart (`OldSessionsDead`).

`MadeByOwner.tla` has claims of its own (TLA+): what an owner made before a delete, a demotion or an admin revoke opens nothing after it (`LinksEnded`, `MoveEnded`), and no such event takes a link that another owner or the admin socket made (`OthersStay`).

`AfterSignOut.tla` has three claims (TLA+). A connection from before an admin revoke, or one that was being made while it ran, carries nothing after it (`WaysEnded`). The end of the old WhatsApp link takes no link made after the revoke (`NewStays`). No call with the token of the member's schedule run works after their removal (`RunEnded`).

Smaller lemmas: `agent_mints_for_manager` (TLA+, core) and `attacker_spawned_agent_is_compromised` (Tamarin, core).

## Findings

Task 7dfadcb8 closed the gaps the model found in admin revoke and member delete: a device paired through a session stolen before the revoke, a link accepted between the two steps of the revoke, and a pairing code minted between the steps of a delete. No lemma expects a counterexample now.

Admin revoke of an owner does not end what that owner's session did before it: a session of another owner that it signed in keeps working, and can sign m in again. The revoke lemmas count a session of another owner as an escape. To end such a takeover, revoke every owner the attacker could reach.

## Helper lemmas and prover settings

The `helper_*` lemmas guide the prover and claim nothing new. Each one is proved before the prover uses it (`reuse`).

- core: `helper_known_code` (the attacker knows a code only when it leaked or the attacker minted it), `helper_known_link` (the attacker knows a link only when it leaked or the attacker minted it), `helper_revoke_link` (the attacker knows a link minted after an admin revoke of m only when it leaked, through a session of another owner, or through a session of m made after the revoke that it knew before the mint), and `helper_known_cred` and `helper_revoke_cred_code` (the attacker holds a device credential only through a code it knew, and after an admin revoke only through a code minted after it). Four main lemmas are `reuse` too: `no_takeover_session` (by induction), `attacker_spawned_agent_is_compromised`, `revoke_new_sessions` (by induction on top of `helper_revoke_link`) and `revoke_no_session_in_between`.
- email: `no_takeover_session` is `reuse`, by induction. No helper lemmas.

Each theory sets its own tactic as the heuristic: `state_first` in core.spthy, `email_first` in email.spthy. The comment above each tactic says the order. Without it, several lemmas do not finish. Some lemmas finish only with other settings in their attributes:

- `heuristic=C`: core `helper_known_code`, `helper_known_link`, `attacker_spawned_agent_is_compromised`; email `mailed_link_secret`, `wall_link_secret`.
- `heuristic=c`: email `no_takeover_session`.
- Every `reuse` lemma hidden (`hide_lemma`): every core `exec_*` lemma.

In core.spthy, a model edit that breaks the device side of admin revoke, the session restriction or the session check at a link mint can show as a `check.sh` time-out, not as a counterexample.

### Stored traces

One flow, core `exec_tab_mints_link`, is shown by a stored witness trace, not by automatic search, which does not find it: the search tries deep source cases first and does not come back to the short trace through the setup claim. The lemma has the trace stored as a proof under it: Tamarin's own output, with every branch except the one that ends in `SOLVED` left out (Tamarin reads a left-out case as `sorry`). Tamarin checks every stored step, so a trace that no longer fits the rules gives "analysis incomplete" and fails the check. Its comment is `// expect: verified (stored trace)`. For such a lemma, `check.sh` loads the theory without `--prove` and reads only that lemma's verdict; it fails the comment on an all-traces lemma.

To find a trace again after a rule change: run `tamarin-prover interactive formal/sign-in`, open the lemma, solve the goals toward the setup claim (`Claim`) until the system is `SOLVED`, export the theory from the server (`/thy/trace/<n>/source`), and copy the lemma's proof, keeping only the branch that ends in `SOLVED`.

## What the model leaves out

- **API tokens.** A token has no `device:manage`, but it has `agent:manage`: it can spawn an agent, and that agent mints pairing codes. The model counts a stolen token as a compromised agent.
- **Company sign-in** (`formal/company-sign-in`), a way in of its own. In the steps of this model it refuses links and wall mails, which only takes traces away, and a revoke also disconnects the member's company account.
- **Failed writes** (but `MadeByOwner.tla` has them for the links and the move, `RestoredSessions.tla` for the sessions, and `AfterSignOut.tla` for the sign-out, not for the removal). Paths where a write to the state files fails and the code rolls back.
- **The peek.** The accept page reads a link outside the auth mutex (`peekInvite`) to choose what to show. The model has only the check that `acceptInvite` does inside the mutex, as one step.
- **Owners made later.** Owners exist from the start (`CreateMember(o, 'owner')`); there is no promotion (`MadeByOwner.tla` has one).
- **A browser that changes member.** A browser whose session ended and that then signs in as another member is a new browser in the model, except for the email code, which signs in the browser that asked (`SignInEmail.tla` `AcceptCode`). A browser keeps its pending cookie after a code accept, which only adds traces.
- **A repeat save of the same unconfirmed address** (a new confirm link, same version).
- **One address on two members.** The code refuses it; the model allows it, which only adds traces.
- **Who extends a link.** Any live owner session extends an owner link; the code extends only for the owner who asks. That only adds traces. `MadeByOwner.tla` has the extension by another owner.
- **Agents of a deleted member** stay with that member in the model. The code passes them to the heir; the model only adds traces.
- Time and rate limits (expiry is a step at any time), TLS and the browser itself (XSS, CSRF), and the setup key (only the operator holds it).
- What a paired device or an agent does after it gets in, and the office tab beyond its session.
- Denial of service: the wall lets anyone void a member's pending email code. The model shows it can happen; no lemma is about it.

`MadeByOwner.tla` also leaves out:

- A request of an agent or an API token of the owner: they keep working after an admin revoke.
- Company sign-in's pause (`formal/company-sign-in`).
- Link rows and move states of an older release, which have only the maker's name.
- A move that another owner began. No event of O ends it (`server/test-support/owner-links-and-move.test.ts`).
- An office that is locked for the move or moved: none of the three events runs there.
- A request of the paired new office that is under way at the event. The server stops the copy that runs (`endPull`).
- An extension by O of another owner's link. It makes the link O's, so an event of O ends it. O learns nothing by it: the answer has no token. `extendInvite` checks O's role, not their session.

`AfterSignOut.tla` also leaves out:

- Agents, API tokens, webhooks and schedules at an admin revoke: they stay.
- A command run and a message to an agent: they hold no run token. How the process of a command ends is not in the module.
- Company sign-in's pause (`formal/company-sign-in`).
- The child of a WhatsApp link that is not complete: such a link is a connect that waits.
- The content of a message.
