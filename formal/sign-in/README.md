# The sign-in model in Tamarin

Two Tamarin theories model how an Isomux office signs people and devices in: sign-in links, email sign-in and the confirm link, sessions, member delete and restore, admin revoke, agents, the offered office tab, and the pairing codes of the browser extension and the computer companion. Tamarin checks each lemma against an attacker who reads, replays and forges every message on the network. The rules copy the server's checks; each rule's comment names the function or route it copies.

## Run it

```
formal/sign-in/check.sh                 # both theories
formal/sign-in/check.sh core.spthy      # one theory
```

It needs Tamarin 1.12 and Maude 3.5 on the PATH (on Linux x86-64 without them, `check.sh` fetches both once, pinned by sha256), and about 8 GB of memory. `check.sh` proves each lemma alone and compares the verdict with the `// expect:` comment above the lemma (a lemma with a stored trace: see "Stored traces"). A time-out, a Tamarin error or a wellformedness warning fails the run. `LEMMA_TIMEOUT` sets the seconds per lemma (default 600). `TAMARIN_RTS` sets the threads and the heap (default `-N8 -M6g`): without a heap cap the prover can take all memory. Last full run: core.spthy about 40 minutes (8 threads), email.spthy about 15 minutes (6 threads). There is no conformance test: the rules copy checks, not values (a lifetime is an `Expire` step, not a number). The manifest (`sources.json`) lists the functions the rules copy; CI fails when one is renamed or removed, and the nightly files a task when one changes.

## The two theories

One theory with every rule does not terminate, so the model has two:

- `core.spthy`: links, sessions, the setup claim, member delete and restore, admin revoke, agents, the offered office tab, pairing codes and devices. Email sign-in is abstract here: `EmailSignIn` gives the mailbox holder a session, and `MailboxSignIn` gives the attacker one.
- `email.spthy`: the email wall, the confirm link, address changes and links bound to an address. It has no delete, restore, revoke, expiry, agents or devices.

Both theories use the same action labels, listed at the top of each file.

### What core assumes from email

`MailboxSignIn(s, m)` can happen at any time, for any member. That gives the attacker more than email.spthy allows. Each core lemma that needs the escape names it: `MemberEscape(m)` and `OwnerEscape()` include `MailboxSignIn`. email.spthy's `no_takeover_session` proves when the attacker gets a session through email: only through the mailbox of an address an owner set on the member, a leaked link or cookie, or an owner's escape. So a core lemma that holds with `MailboxSignIn` as an escape holds for the real email sign-in, with "an owner set an address on m whose mailbox the attacker holds" in place of `MailboxSignIn(s, m)`. Lemmas 9 (no device takeover) and 10 (pairing binds the minter) hold for email sign-in only through this argument. Lemma 5 (delete) is proved only in core: email.spthy has no delete.

## The model

- **Secrets.** Link tokens, session ids, pairing codes and device credentials are fresh names. The server keeps only their hash `h(x)`, and `DiskRead` rules give the attacker every stored hash.
- **Server state.** A persistent fact for what the code keeps, a linear `Row` for a link row (an accept spends it). A pairing code is persistent, and the `code_unspent` restriction makes it single use. The code's checks are guard actions (`Live`, `Held`, `Current`, `CodeHeld`, ...) with a restriction each. No rule consumes and re-creates a state fact: Tamarin cannot close that loop.
- **Time.** There is no clock. `Expire` and `ExpireCode` are steps that can happen at any time, and `Extend` brings an expired owner link back (`extendRefusal`).
- **Members.** Delete is two steps, in the code's order, each one a separate mutex section: `DeleteUser` (the paired devices and their codes, then the record, in one synchronous block) and `Evict` (sessions, then links). `Restore` brings the member back with the same id. Nothing compares versions of a member: what a delete does not remove still works after a restore.
- **Admin revoke** is one step, `Revoke`, as `revokeSignIns` runs it in one mutex section: the sessions, the unused links, and the paired devices with their pending codes. It also removes the sign-in email, which the model leaves out: core counts a mailbox sign-in as an escape.
- **Requests.** A request acts with the session it came with, and the rule that acts checks the session there (`UseSession`). A request can finish after an admin revoke or a delete that started once it was authorized; the link and code mints check the caller's session again at the mint (`mintInvite`, `callerLive`), so the check at the act is the code's. Each acting rule has a browser form (the member's human) and an attacker form (a session it knows).
- **Channels.** A link reaches the member's human out of band, and mail reaches the mailbox of its address. `LeakLink`, `LeakCookie`, `LeakCode` and `CompromiseMailbox` give each one to the attacker. The session cookie is HttpOnly: only `LeakCookie` gives it out.
- **Browsers.** A browser signed in as a member holds that member's session. It accepts a link only of that member (the conflict page). A confirm link in a browser signed in as its member confirms the address and makes no session.
- **Agents.** An agent acts for its manager. Its only reach here is `device:manage` (an agent mints a pairing code for its manager). An agent made through the attacker's session is the attacker's. An agent that drives a tab its member offered on the office acts with that browser's session (security audit 6.5); with "All agents", agents of every member can. The model gives the attacker that drives the tab the session itself: every use of a session checks it, so the attacker can do no more with it than with the tab while the session lives.
- **Email.** An address has versions: each change makes a new one, so a link bound to an old version is dead even when the address comes back. Only an owner sets an address.

### Simplifications in email.spthy

Each one keeps every attack of the code:

- **Owner moves are free.** `SetEmail*`, `RemoveEmail` and `MintOwnerMailedLink` need no owner session: any owner does them at any time. That allows more traces than the code, so a lemma that holds here also holds for the code. "A member cannot set their own address" holds by the shape of the rules (only owner rules set an address), not by a lemma. `MintOwnerLink` keeps its owner session.
- **No accept in a signed-in browser.** Such an accept has the same effect as the accept in a signed-out browser, and core.spthy proves the member check (lemma 11).
- **Accepts by kind.** `AcceptUnbound`, `AcceptBound` and `AcceptConfirming` (each with a twin for the attacker's browser), and `ConfirmOnly`. A restriction keeps the code's check for each kind.
- **The wall is two steps**, `WallRequest` and then the mint, so other steps can come between them.

## What it proves

The numbers are the lemma numbers in the theories. Lemmas 1-4 and 10 restate a guard almost one for one: they prove that every path checks it, not that the guard is right. The content is in 5, 6/7, 8, 9 and 12, where several checks combine.

| Lemma                                                            | Theory | Claim                                                                                                                                                                                                      |
| ---------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 `link_single_use`                                              | both   | Each link works once, also across the accept and confirm-only paths.                                                                                                                                       |
| 2 `code_single_use`                                              | core   | Each pairing code works once.                                                                                                                                                                              |
| 3 `replaced_link_dead`                                           | both   | A newer link of the same kind ends the older one, also after an extension.                                                                                                                                 |
| 4 `replaced_code_dead`                                           | core   | A newer code of the same store ends the older one.                                                                                                                                                         |
| 5 `deleted_*`                                                    | core   | After a member delete, sessions, links, codes and devices made before the record went never work again, also after a restore.                                                                              |
| 6 `address_*`, `confirm_current_address`, `email_link_matchable` | email  | A link bound to an address works only while its member holds that address. An address change kills it, also when the address comes back. A wall link signs in only while the wall would match the address. |
| 7 `confirm_needs_mailbox`                                        | email  | A confirmation needs a link mailed to that address.                                                                                                                                                        |
| 8 `no_takeover_session`                                          | both   | The attacker knows a session of a member only through a leaked link or cookie of that member, a mailbox of an address an owner set on it, an agent on a tab it offered, or the same for an owner.          |
| 9 `no_takeover_device`                                           | core   | The attacker holds a device of a member only through the code, an agent of the member, or one of the escapes of 8.                                                                                         |
| 10 `pairing_binds_minter`, `honest_device_paired_to_minter`      | core   | A pairing binds a device only to the member the code was minted for.                                                                                                                                       |
| 11 `no_session_swap`                                             | both   | A browser signed in as one member never accepts another member's link while its session lives.                                                                                                             |
| 12 `revoke_*`                                                    | core   | After an admin revoke of m, the attacker holds a session or a device of m only through a new escape after the revoke, an agent of m, or a session of another owner. Verified under one open helper, below. |
| 13 `exec_*`                                                      | both   | Each honest flow can run.                                                                                                                                                                                  |

Smaller lemmas: `mailed_link_secret` (a mailed link reaches the attacker only through its mailbox), `confirm_in_signed_in_browser_only_confirms`, `agent_mints_for_manager`, and `attacker_spawned_agent_is_compromised`.

## Findings

Task 7dfadcb8 closed the gaps the model found in admin revoke and member delete: a device paired through a session stolen before the revoke, a link accepted between the two steps of the revoke, and a pairing code minted between the steps of a delete. No lemma expects a counterexample now.

Admin revoke of an owner does not end what that owner's session did before it: a session of another owner that it signed in keeps working, and can sign m in again. The revoke lemmas count a session of another owner as an escape. To end such a takeover, revoke every owner the attacker could reach.

### Not proved

Tamarin does not decide `revoke_new_sessions` (`// expect: open (timeout)`): after an admin revoke of m, the attacker knows a session of m made after it only through a new escape or a session of another owner. It stayed open under the default tactic, heuristics C and s and three custom tactics, also with helpers that split it by how the attacker comes to know the link or the session (they verify, and did not close it). `revoke_no_session_in_between` reuses it, and `revoke_contains` reuses `revoke_no_session_in_between`, so both are verified only under it. `check.sh` passes the lemma only when it times out with no verdict.

Two revoke cases rest on this lemma alone: a session from a link accepted between two steps of a revoke, and a link minted after the revoke by a request authorized before it. A model edit that brings either back still passes `check.sh`. The server tests in `server/test-support/admin-socket-operator.test.ts` guard them.

## Helper lemmas and prover settings

The `helper_*` lemmas guide the prover and claim nothing new. Each one is proved before the prover uses it (`reuse`).

- core: `helper_browser_one_member` (a browser holds sessions of one member), `helper_code_minted` (a redeemed code was minted for that member), `helper_session_secret` (lemma 8, by induction), `helper_session_made` (a used session was made before), `helper_known_code` (the attacker knows a code only when it leaked or the attacker minted it), `helper_known_cred` and `helper_revoke_cred_code` (the attacker holds a device credential only through a code it knew, and after an admin revoke only through a code minted after it), and `revoke_new_sessions` (open, above). Two main lemmas are `reuse` too: `attacker_spawned_agent_is_compromised` and `revoke_no_session_in_between`.
- email: `helper_version_unique`, `helper_version_set`, `helper_set_version`, `helper_holds_version`, `helper_bound_version` and `helper_confirmed_holds` (how address versions, bound links and confirmations relate), and `helper_session_secret` (lemma 8, by induction).

Each theory sets its own tactic as the heuristic: `state_first` in core.spthy, `email_first` in email.spthy. The comment above each tactic says the order. Without it, several lemmas do not finish. Some lemmas finish only with other settings in their attributes:

- `heuristic=C`: core `helper_browser_one_member`, `helper_known_code`, `attacker_spawned_agent_is_compromised`, `revoke_new_sessions`, `deleted_devices_dead_before_record`, `exec_owner_link`, `exec_extend_then_accept`; email `helper_bound_version`, `address_bound`, `mailed_link_secret`, `no_session_swap`, `exec_wall_first_sign_in`.
- `heuristic=c`: email `helper_session_secret`, `replaced_link_dead`, `address_change_kills_links`.
- `heuristic=s`: core `exec_self_link`.
- Every `reuse` lemma hidden (`hide_lemma`): every core `exec_*` lemma; email `exec_owner_mailed_link`, `exec_address_back_and_forth`, `exec_wall_confirmed`, `exec_confirm_signed_out`, `exec_confirm_only`.

In email.spthy, a model edit that breaks the confirm-only or confirmed-address path shows as a `check.sh` time-out, not as a counterexample: the same search limit as the stored traces. In core.spthy, a model edit that breaks the device side of admin revoke or the session restriction can also show as a time-out.

### Stored traces

Five flows are shown by a stored witness trace, not by automatic search, which does not find them: core `exec_codes_per_store`, `exec_tab_mints_link`, email `exec_wall_confirmed`, `exec_confirm_signed_out` and `exec_confirm_only`. The search tries deep source cases first (for example a browser signed in through a bound link) and does not come back to the short trace through the setup claim. Each of these lemmas has the trace stored as a proof under it: Tamarin's own output, with every branch except the one that ends in `SOLVED` left out (Tamarin reads a left-out case as `sorry`). Tamarin checks every stored step, so a trace that no longer fits the rules gives "analysis incomplete" and fails the check. Their comment is `// expect: verified (stored trace)`. For them, `check.sh` loads the theory without `--prove` and reads only that lemma's verdict; it fails the comment on an all-traces lemma.

To find a trace again after a rule change: run `tamarin-prover interactive formal/sign-in`, open the lemma, solve the goals toward the setup claim (`Claim`) until the system is `SOLVED`, export the theory from the server (`/thy/trace/<n>/source`), and copy the lemma's proof, keeping only the branch that ends in `SOLVED`.

## What the model leaves out

- **API tokens.** A token has no `device:manage`, but it has `agent:manage`: it can spawn an agent, and that agent mints pairing codes. The model counts a stolen token as a compromised agent.
- **Failed writes.** Paths where a write to the state files fails and the code rolls back.
- **The peek.** The accept page reads a link outside the auth mutex (`peekInvite`) to choose what to show. The model has only the check that `acceptInvite` does inside the mutex, as one step.
- **Owners made later.** Owners exist from the start (`CreateMember(o, 'owner')`); there is no promotion.
- **A browser that changes member.** A browser whose session ended and that then signs in as another member is a new browser in the model. `helper_browser_one_member` holds only there.
- **A repeat save of the same unconfirmed address** (a new confirm link, same version).
- **One address on two members.** The code refuses it; the model allows it, which only adds traces.
- **Who extends a link.** Any live owner session extends an owner link; the code extends only for the owner who asks. That only adds traces.
- **Agents of a deleted member** stay with that member in the model. The code passes them to the heir; the model only adds traces.
- Time and rate limits (expiry is a step at any time), TLS and the browser itself (XSS, CSRF), and the setup key (only the operator holds it).
- What a paired device or an agent does after it gets in, and the office tab beyond its session.
- Denial of service: the wall lets anyone void a member's pending email link. The model shows it can happen; no lemma is about it.
