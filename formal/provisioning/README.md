# Hosted provisioning in TLA+

`Provisioning.tla` is a model of one Hosted order from Checkout to the end of its subscription: the storefront opens a Checkout session and records it, the customer pays, Stripe sends webhooks (late, twice, out of order or never), the checkout poll covers a missed webhook, a daily refresh re-fetches every linked subscription of an office that is not deprovisioned, the provisioner arms and sends the one paid create, the provider answers created, ambiguous or rejected, `find` recovers an unanswered create, the SSH chain installs the customer's key, the cancellation lifecycle powers the box off, and the end of Stripe's retries powers it off until the customer pays. Processes crash between any two steps, and a lease can run out under a hung worker.

TLC checks that one paid order makes at most one box, that no box runs without a payment, that an office's key reaches only its own box, that an ended subscription leaves no running box, and that a paying customer's box comes back on. It found three ways for a box to keep running after its subscription ended with nobody told, one way for a paid order to end with no box and nobody told, and one way for a paying customer's box to stay off for good (Findings; all are fixed).

## Run it

```
formal/provisioning/check.sh                 # every check, about 5 hours with 6 workers
formal/provisioning/check.sh safe-one-box    # one check (a label in check.sh)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS`, `TLC_HEAP` and `TLC_DISK_MB` set the threads, the heap and the cap on TLC's state files; `TLC_KEEP=1` keeps every log. CI does not run it. `conformance.test.ts` runs in the normal test suite: it compares the spec's copied constants with the code, and checks that each action's `\* code:` line names a function that exists.

## The grain

One action is one database transaction or one call to Stripe or the provider, never both. Each action names its code on a `\* code:` line. The transactions:

- **Webhook:** the fetch of the session and the subscription is one action; `applyEvent` (the event-id check, the row, the fetched truth, the linkage, the episode, the dunning raise, the gate, the event-id claim) is the next. A process holds one delivery at a time, which keeps the per-subscription chain of `webhook.ts`.
- **Poll:** the fetch, then `applyPolledCheckout` or `recordTerminalOrdinarySession`.
- **Refresh:** the version read and the subscription GET are one action; `applyRefreshedSubscription` (the stale guard, then the webhook's decision with no event claimed) is the next. A snapshot that changes nothing writes nothing.
- **Stale guard:** every fetch records the row version it read before the GET, and every apply refuses a snapshot whose row moved since (`StaleStripeSnapshot`): nothing is written, and the event stays unclaimed.
- **Create:** the handler's read of the operation's evidence and the intent under its lease, the arm transaction (intent insert and the CAS fenced on that lease), the provider call, the settle transaction (intent CAS, operation CAS, `adoptAssetIn`), and the tick's finish (operation status and attention). A sign-in to the provider that fails before the arm writes nothing the model keeps, so it is the model's crash before the arm. Each lease has its own worker slot, so a hung holder whose lease ran out goes on beside the next holder.
- **Order again:** an operator's new order after a refusal (`order-again.ts`) is one action: the checks, the new operation with the next intent id, and the close of the refused order's attention rows. The code plans first, with a find and a fresh Stripe read, and orders in a later transaction. That transaction reads the rows again and refuses when they no longer give the plan's order, so an order never rests on an older check than its own. The checks of the access window and of other live operations only refuse more, and the model leaves them out.
- **Find:** the provider call, then `adoptAsset`, then the finish.
- **Dunning:** the end of the retries asks for the power_off in the webhook's transaction; the tick's lease, the provider call and the finish (succeeded and suspended) are one action each. The payment's transaction cancels a power_off that still waits, or asks for the resume of a suspended office. The lifecycle tick's repair is one transaction, and the resume's provider call and finish are one action each.
- **Storefront:** Stripe's session create, then `recordOrdinaryCheckoutSession`; the web's read of an expired session, then the terminal mark and the advance.

## What the model leaves out

The clock (an order of steps, not dates; the retention and grace periods collapse to "later"), reinstatement checkouts, enterprise billing, the operator CLI's checkout, DNS, TLS and installer steps other than "the key goes to the box the asset row names", reboots and the customer's restart (the key step waits while the box restarts for updates), provider term renewals, the payment lifecycle's mails and dates (an end by Stripe reuses the power-off and deletion steps of a cancellation), the deletion of an office that never pays again, and the host key pinning of first contact.

Of dunning it also leaves out a second episode's own power_off (so the rule that an office has one live power_on), a cancellation that a restart replaced (it needs a reinstatement), the refusal to resume a cancelled office (in the model a cancelled subscription never becomes healthy again, so nothing can break it; `control-plane/paid-in-power-off.test.ts` and `resume.test.ts` cover it), and a resume that still waits when the subscription ends (the model's cancellation powers the box off whenever it runs; the code's does so once).

## Properties

| Property             | Kind     | Claim                                                                                                          |
| -------------------- | -------- | -------------------------------------------------------------------------------------------------------------- |
| `AtMostOneBox`       | safety   | An office has at most one box at the provider, over all its orders, and no box is two offices' asset.          |
| `NoBoxWithoutCharge` | safety   | Every box belongs to an office whose customer paid.                                                            |
| `KeysOnlyToOwnBox`   | safety   | An office's key, secrets and invite reach only its own box, and its asset row names only a box with its stamp. |
| `OneChargePerOffice` | safety   | One office is charged by at most one Checkout session.                                                         |
| `PaidGetsBox`        | liveness | With a working provider, a paid office gets exactly one running box with its key, or its subscription ended.   |
| `EndedStops`         | liveness | An ended subscription leaves no running box, or a person is told.                                              |
| `NoOrphanBox`        | liveness | A box at the provider is adopted, or a person is told.                                                         |
| `NoOrphanCharge`     | liveness | A paid office gets its box, or a person is told, or its subscription ended (a refund is an operator's cancel). |
| `PaidComesBack`      | liveness | A paying office whose box is off gets it on again, or stops paying.                                            |
| `ResumeOnlyPaid`     | safety   | The repair opens a power_on only for a subscription that is paid up.                                           |

"A person is told" is an attention row about the property's condition, raised at one of the code's raise sites: an ambiguous or fatal create result (`tick.ts` finish, and for a rejected create also the settle), a deadline (`evaluateDeadlines`), a refused adoption (`persistAdoptionRefusal`), a subscription that expired with a dunning episode open (`dunning.ts` decide), a power_off that failed because the office has no box (the tick's finish), a link refused for prior-customer data (`applyFetchedStripeTruth`), and a paid office with no operation after 30 minutes (`sweepProvisioningStalls`). The model has no free raise action. Each liveness property accepts only the reasons about its own condition:

- `EndedStops`: the dunning raise, a failed power_off, or a create, find or stall reason while the asset row names no box (a box nobody adopted is not the lifecycle's to stop). The warning that Stripe ended a subscription does not count: the box must go off.
- `NoOrphanBox`: an ambiguous create or find, a deadline, a refused adoption.
- `NoOrphanCharge`: a create, find, deadline or stall reason, or a refused link for prior-customer data.

Fairness: weak fairness on every server step (the record, the advance, the webhook processors, the poll, the refresh, the provisioning sweep, the create, find and finish steps, the SSH chain, the lifecycle, the dunning power_off, the repair and the resume) and on the provider listing a new box and on the stall sweep; strong fairness on the deadline pass, which looks only at an unleased operation. None on the customer, Stripe's changes, Crash, Drop, Steal, the abandoned-office sweep, a takeover or an order again.

## Configs

| Config           | What it varies                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| `MCSafe`         | One office, two Checkout generations, a faulty provider, delayed payment, a crash, a steal, a drop. |
| `MCIsolation`    | Two offices, a faulty provider; no crash, steal or drop (two offices with them pass 140M states).   |
| `MCLive`         | A working provider; a crash or a lost lease anywhere except the two points of `CrashPoints`.        |
| `MCLiveCrash`    | A working provider and a crash between the arm and the call.                                        |
| `MCLiveDrops`    | Stripe gives up on both events a payment sends.                                                     |
| `MCLiveFaulty`   | A faulty provider: ambiguous and rejected creates, unproven and indeterminate finds.                |
| `MCRejectCrash`  | A faulty provider and a crash or a lost lease after a rejected create is written.                   |
| `MCDispute`      | Stripe may end a subscription with `payment_disputed`.                                              |
| `MCStaleDunning` | A dunning cancel may land before the processor saw `past_due`.                                      |
| `MCDropEnd`      | Stripe may give up on `customer.subscription.deleted`.                                              |
| `MCPollRace`     | Stripe may change a subscription while a poll is between its fetch and its write.                   |
| `MCTwoProcs`     | Two webhook processes, as in a deploy overlap.                                                      |
| `MCDunning`      | Stripe may stop its retries; the office is already served at the start (`StartServed`); a crash.    |
| `MCDunningEarly` | Stripe may stop its retries before the office has its box.                                          |
| `MCOrderAgain`   | A faulty provider, and an operator orders again after a refusal; a crash, a steal, two boxes.       |

## Findings

F1 to F3 end the same way: the subscription has ended at Stripe, the box keeps running, the provider keeps billing us, and no attention row is open.

- **F1, an ended subscription that no machine owns** (`MCDispute`, `MCStaleDunning`). FIXED (task 4f950673): `dunning.ts` decide now powers off the box of any subscription Stripe ends for a reason other than `cancellation_requested`, and `EndedStops` holds in both configs (`dispute-ended`, `stale-dunning-ended`). Before, `decideLifecycle` acted only on `cancellation_requested`, `decidePaymentLifecycle` only after a dunning power-off, and `dunning.ts` raised only when a dunning episode was open, so a subscription that Stripe ended with `payment_disputed`, or with `payment_failed` when the first event the processor applied already fetched `canceled`, fell through all three.
- **F2, a missed end event is never repaired** (`MCDropEnd`). FIXED (task be694469): the lifecycle cadence re-fetches every linked subscription that has not ended once a day and applies it through the webhook's decision (`stripe/subscription-refresh.ts`), and `EndedStops` holds (`dropped-end`). Before, once a subscription was linked, only a webhook refreshed its cached status. When Stripe gave up on `customer.subscription.deleted` (three days of failed deliveries), the cache said `active` for good. The checkout poll covers only an unlinked subscription. The support runbook's refund steps tell the operator to confirm the cancel reached the control plane, which covers a refund, not a customer's own cancel.
- **F3, an older fetch can overwrite a newer one** (`MCPollRace`, `MCTwoProcs`). FIXED (task be694469) twice over: every apply now refuses a snapshot whose row moved after its version was read (`StaleStripeSnapshot`), and the refresh repairs a stale write within a day. `EndedStops` holds (`poll-race`, `two-procs`), and holds with either fix removed (M14, M15 below). Before: the poll fetches, the customer or an operator cancels, the webhooks link and cancel the row, and the poll then writes the `active` it fetched. Two webhook processes do the same with fetch-fetch-apply-apply. The CAS compared against the version that the same transaction had just read, so an older snapshot that committed second won, and nothing repaired it.

- **F4, a rejected create can end with nobody told** (`MCRejectCrash`). FIXED (task 7bf37e76): the handler's settle callback raises the critical attention row in the settle transaction, with the reason the finish raises, so the finish's raise adds no second row. `NoOrphanCharge` holds (`reject-crash-orphan-charge`). Before: `settleOutcome` wrote a rejected create as `failed` in its own transaction, and the tick's finish raised the critical attention row in the next one. A crash, or a lease that ran out, between the two left a paid office with a terminal create and no attention row. The deadline pass looks only at live operations, and the stall sweep only at an office with no operation at all, so neither caught it.

- **F5, a paying customer's box stays off for good** (`MCDunning`; found by a second model of the billing code, checked against the real store). FIXED (task 4ba2d321): a payment cancels a dunning power_off that still waits (`cancelPendingSuspension`), and the lifecycle tick asks for the resume of an office that is suspended while the subscription on its power_off is paid up (`decidePaymentLifecycle`). `PaidComesBack` holds (`dunning-comes-back`), and M17 + M18 bring the fault back. Before: the customer paid after Stripe stopped its retries and before the power_off ran. The payment closed the episode, and its resume request was refused, because the office was not suspended yet. The power_off then ran without a look at the subscription, and nothing repaired it.

## Known gaps by design

- **K1, a crash between the arm and the call stalls the order** (`MCLiveCrash`). The intent is latched, the create never went out, and `find` answers null for ever. The code cannot tell this from a create that went out and is not listed yet, so it waits for a person: the deadline pass raises it (`NoOrphanCharge` holds in `MCLiveCrash`). This is the design's rule that a paid duplicate is worse than a stalled signup.

## Assumptions

- **A1, a renewal comes after the create opened.** The first renewal is a month after the payment and the provisioning sweep runs every minute. Without this, a `past_due` before the first sweep closes the gate until the customer pays again.
- **A2, the customer gets a Checkout URL only for the recorded session** (`openReservedCheckout`: the URL goes back only when `recordOrdinaryCheckoutSession` wrote the session or finds it already written). So an unrecorded session is never paid, and the four-day hold of an `opening` reservation (`reservation-hold.ts`) is safe without a clock. M7 removes this.
- **A3, the hold covers a session and Stripe's retries** (`TimingHolds`). The margin is zero: 96 h = 24 h + 72 h, and the hold counts from the reservation's `updated_at`, which is before the session exists. It matters only under M7.
- **A5, a refund ends the subscription.** A refund in the Stripe Dashboard leaves the subscription active; the support runbook (`internal-docs/support-runbook.md`, "Close the office after the refund") makes the immediate cancel a required step, with `cancellation_requested`. `NoOrphanCharge` reads an ended subscription as that refund.
- **A4, Stripe's facts:** a session lives at most 24 h, an expired session cannot be paid, and one idempotency key returns one session. So a generation moves on only after its session expired, and `OneChargePerOffice` holds. M12 removes the expiry check.
- **A6, a refused order made no box.** The provider's 4xx answer to an order is final. An order from before task 272f3cd3 can also be `rejected` after a failed sign-in to the provider: nothing was sent then, so it made no box either. `planOrderAgain` also asks `find` about each refused order, and the model leaves that second guard out.

## Mutants

Each one is a code change written into the spec as a flag; `check.sh` expects its named property violated.

| Mutant    | Code it stands for                                                                         | Breaks                                    |
| --------- | ------------------------------------------------------------------------------------------ | ----------------------------------------- |
| M1 + M2   | The intent insert without its primary key, and the handler without its evidence check.     | `AtMostOneBox`                            |
| M1 + M13  | The intent insert without its primary key, and the arm's CAS without its fence.            | `AtMostOneBox`                            |
| M5        | Linkage of a never-paid subscription and a gate without its status check.                  | `NoBoxWithoutCharge`                      |
| M7        | A Checkout URL before the session is recorded.                                             | `NoOrphanCharge`                          |
| M8        | No power-off and no raise for a subscription Stripe ended.                                 | `EndedStops`                              |
| M9        | A null find read as "never created", and the create opened again.                          | `AtMostOneBox`                            |
| M10       | No checkout poll.                                                                          | `PaidGetsBox`                             |
| M11       | A find that ignores the stamp.                                                             | `KeysOnlyToOwnBox`                        |
| M12       | A new generation while the old session is still open.                                      | `OneChargePerOffice`                      |
| M14       | No subscription refresh.                                                                   | `EndedStops` (`MCDropEnd`)                |
| M14 + M15 | No refresh, and an apply that compares against the version it just read (no stale guard).  | `EndedStops` (`MCPollRace`, `MCTwoProcs`) |
| M16       | A rejected create raised only by the finish, not in the settle.                            | `NoOrphanCharge` (`MCRejectCrash`)        |
| M17 + M18 | No cancel of a waiting power_off at the payment, and no repair (the code before F5's fix). | `PaidComesBack` (`MCDunning`)             |
| M18       | No repair: a payment while the power_off runs.                                             | `PaidComesBack` (`MCDunning`)             |
| M19       | A repair that does not check that the subscription is paid up.                             | `ResumeOnlyPaid` (`MCDunning`)            |
| M20       | An operator's new order for an office whose last order has no clear answer.                | `AtMostOneBox` (`MCOrderAgain`)           |

Mutants that do not die alone, and why. For each, `check.sh` first reaches a state that only the mutated branch makes (`W_FiredM1` and the others), so the hold is not on a mutant that never fired.

- **M1 alone.** A handler whose lease ran out reads "nothing persisted" and arms after the next holder did; its insert passes, and the arm's fenced CAS rolls it back.
- **M13 alone.** The stale handler's CAS passes, and the primary key refuses its insert, or it arms first and the next holder's insert is refused.
- **M14 alone** in `MCPollRace` and `MCTwoProcs`. The stale guard refuses the older snapshot, so the row keeps the end (`W_FiredM14`: a refusal with no refresh). It dies alone in `MCDropEnd`, where only the refresh can learn of the end.
- **M15 alone** in `MCPollRace` and `MCTwoProcs`. The older snapshot writes `active` back (`W_FiredM15`), and the next refresh writes the end again. The model's refresh fetches only when Stripe differs from the row, which is exact only without mutants: under M15 it leaves out the refresh's own stale write (a snapshot equal to the row when fetched, applied after a webhook moved the row), which the next refresh would repair too.
- **M17 alone.** The power_off that waited runs (`W_FiredM17`), and the repair turns the box on again. The cancel spares the customer that stop.
- **M2 alone.** The handler reaches the arm with an intent already latched, and the primary key refuses the insert.
- **M3 alone.** An unproven find still matches the stamp, so with at most one box per stamp it can only adopt the office's own box.
- **M4** (the gate without its "any create row" check): the gate opens the create again after a rejection, and the handler finds the rejected intent and stops.
- **M6** (a settle without its fence): a stale settle writes the same box, or the same answer, again.
