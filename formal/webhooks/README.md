# The webhooks model in TLA+

`Webhooks.tla` is a model of webhooks: a member, an agent or an API token makes a hook with a target (an agent, or a schedule), an outside sender signs deliveries with the hook's secret, and the server checks the signature, keeps one row per body in the dedup window, and enqueues a message to the agent or starts a run of the schedule. TLC checks that a delivery reaches only the hook's target of that moment and only within the hook owner's rights, that it carries the webhook mark, that a forged or replayed delivery runs nothing, and that a principal that lost its rights on a hook can no longer drive it.

The model copies `resolveWebhookFields` and `webhookTargetPrecondition` in `server/routes/handlers/webhooks.ts`, the route guards of the hook routes (`server/routes/table.ts`, as the conformance block `WHO_MAY` records them), `handle` and `dispatch` in `server/webhooks/ingress.ts` (stages 1 to 13), the claim, the settle and the restart conversion of `server/webhooks/deliveries.ts`, `ownerReachesAgent` and `ownerMayRunCronjob` in `server/identity/target-reach.ts`, `madeRecordsMove` in `server/isomux-office.ts` with `moveAgentWebhooks` in `server/office-webhooks.ts` (a hook that moves with its maker agent gets a new secret), and the member delete in `server/office-users-routes.ts` (turn off, the agent transfers, then each hook passes to the heir with a new secret).

## Run it

```
formal/webhooks/check.sh                  # every model, witness, mutant, gap and limit
formal/webhooks/check.sh WebhooksOwners   # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. The whole run takes about 14 minutes with 4 workers. CI does not run it. `conformance.test.ts` runs in the normal test suite.

## What the model holds

- **The office:** office owners mO (the heir of a deleted member: the oldest owner who is not being removed, and a paused one only when all are paused) and mB, member mA with a grant on room r1. Agent a1 (mA's) in r1, agent a2 (mB's) in r2. Schedule j1 is mA's, j2 is mO's. API token t1 of mA with the webhooks area. One hook, made at most once.
- **Who knows a secret:** the creator gets it in the create answer (a member, an agent or a token), the owner and an office owner read it, the owner, an office owner and the maker agent rotate it. Each holder can sign. An office owner's agent at Standard (a2) may change or delete a member's hook but never gets its secret. Anyone can send a signed request again (a replay); nobody signs without the secret.
- **A delivery:** stages 1 to 3 (the hook exists and is on), the body read (an await), stages 1 and 3 again, the signature against the current secret, the claim and the dispatch in one step (no await from the re-read to a run start or to the agent check), then for an agent `prepareAgent` (an await) and the checks again before the enqueue.
- **Office changes**, in families a model turns on: hook edits (`edit`), secret reads and rotates (`secret`), room grants and agent moves and kills (`rooms`), an office owner made a member (`roles`), access and token changes (`access`), agent manager changes (`manager`), member deletes as their steps (`delete`). From the start of their delete a member gets no new hook. Their other changes stay free in the model, and the server refuses them (`server/member-removal.ts`), so the model allows more than the code.

| Model            | Families                                                       | In flight | Bodies | Distinct states | Time    |
| ---------------- | -------------------------------------------------------------- | --------- | ------ | --------------- | ------- |
| `WebhooksOwners` | edit, secret, roles, manager, delete                           | 1         | 1      | 2,220,962       | 1.5 min |
| `WebhooksDelete` | edit, delete (5 changes: the heir turns a passed hook back on) | 1         | 1      | 49,477          | 2 s     |
| `WebhooksReach`  | edit, rooms, access                                            | 1         | 1      | 156,194         | 5 s     |
| `WebhooksDedup`  | edit                                                           | 2         | 2      | 124,333         | 5 s     |
| `WebhooksClaim`  | none; one signed body sent twice at once                       | 2         | 1      | 703             | 0 s     |
| `WebhooksCrash`  | edit, with a restart at any step                               | 2         | 2      | 3,019,693       | 2.2 min |

Times: 4 TLC workers on a desktop box, 2026-12-05. `MaxSteps` bounds the office changes of a behaviour (5 in Delete, 4 in Owners and Reach, 2 in Dedup and Crash, 1 in Claim), `MaxSent` the signed requests (2; 1 in Claim), `MaxGen` the rotates by a person (2), and a behaviour has at most 3 runs.

## What it proves

| Property                | Claim                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OnlyCurrentTarget`     | A delivery enqueues to an agent or starts a run of a schedule only while the hook exists, is on and names that target.                                 |
| `OwnerRightsAtDispatch` | At that step the hook owner reaches the agent's room, or is an office owner or the schedule's owner.                                                   |
| `MarkedOutside`         | What a delivery enqueues carries the webhook mark, never the owner's. The authority model takes it from there (`W_HookDrivesShell`, the taint models). |
| `NoDeadTarget`          | A deleted agent gets nothing.                                                                                                                          |
| `NoForgedRun`           | A delivery runs only when it was signed with the secret that is current at the signature check.                                                        |
| `NoFormerHolder`        | No delivery runs from a request a principal signed after it lost its rights on the hook.                                                               |
| `NoFormerHolderStrict`  | At the enqueue or the run start, the signer still holds rights on the hook, or the secret it signed with is still current.                             |
| `ReplayOnce`            | In one dedup window a body runs at most once, plus once for each of its runs in that window that a restart cut before its row was written.             |

**Outlives.** The task asks that a webhook outlive neither its maker's rights nor its target agent. The record stays after its target agent goes or its owner loses the agent's room, so that the owner sees the failed rows; the model reads the rule as "nothing runs": each dispatch checks the target and the owner's reach again (`OwnerRightsAtDispatch`, `NoDeadTarget`). A hook belongs to its owner, not to the agent that made it (`handlers/webhooks.ts`, [ownership]), so it outlives that agent by design.

**Rights.** A principal holds rights on the hook while the guards let it read or rotate the secret, or change the hook. At `RightsLevel = "member"` (every model above) an agent, also a killed one, or a token that acts for the hook's live owner holds the owner's rights: the design gives the secret to the creator so that its own job (a timer, a script) sends the deliveries, and that job is the member's. `WebhooksPrincipal` takes each principal on its own: a maker agent moved below Standard, a killed agent or a revoked token then keeps a working secret, and `NoFormerHolder` breaks, as `check.sh` expects. That reading is not the design, so it is no finding. Below Standard an agent has no shell, so it cannot send a signed POST. A token revoke does not give a new secret to what the token read before, as it does not change the secret values the token could show (`secret:show`).

Witnesses (each must be reachable): a dispatch to an agent and to a schedule (in Reach and in Owners), a hook passed to the heir (`W_DelPass`), an office owner's secret read (`W_OfficeRead`), a retry of a retryable row (`W_Retry`), a run again after a restart (`W_CutRedispatch`).

Mutants (each must break its property):

| Mutant                | Defect put back                                                                                               | Breaks                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `noReread`            | no new look at the hook and its secret after the body read                                                    | `NoForgedRun`, `OnlyCurrentTarget`             |
| `noRecheck`           | no new look at the hook and the owner's reach after `prepareAgent`                                            | `OnlyCurrentTarget`, `OwnerRightsAtDispatch`   |
| `noRunCheck`          | the dispatch does not check that the owner may run the schedule                                               | `OwnerRightsAtDispatch`                        |
| `splitClaim`          | the claim's lookup and append are two steps (in `WebhooksClaim`: the shortest double run, two equal arrivals) | `ReplayOnce`                                   |
| `dispatchedRetryable` | a claim takes a dispatched row again                                                                          | `ReplayOnce`                                   |
| `restartAll`          | the boot turns every row retryable, not only the pending ones                                                 | `ReplayOnce` (another body's cut excuses none) |
| `rearmAfterCut`       | the boot also turns the dispatched row of a body cut before retryable                                         | `ReplayOnce` (one cut excuses one run)         |
| `noRotateOnMove`      | a hook that moves with its maker agent keeps its secret                                                       | `NoFormerHolder`                               |
| `noRotateAtPass`      | a deleted member's hook passes to the heir with its secret                                                    | `NoFormerHolder`                               |
| `noSecretRecheck`     | no new look at the secret after `prepareAgent`, where a manager change can give a new one                     | `NoFormerHolderStrict`                         |
| `markOwner`           | the enqueue carries the owner's mark                                                                          | `MarkedOutside`                                |

## Findings

- **An office owner keeps the secrets they read** (gap `officeReadKept`, `NoFormerHolder`; task 4bc29cfa, open since task 438900d2). An office owner may read the secret of every member's hook. When that owner is made a member or deleted, nothing gives those hooks a new secret, so deliveries they sign later still run on the member's target.

## Runs that must hold

- **A guard the properties do not need** (`noReachCheck`): the reach check before `prepareAgent` (stage 12). With it off, `WebhooksReach` holds every property: the check after the await still refuses an agent the owner does not reach. It saves the await and the daily hold for a target that cannot take the message.
- **An ablation** (`rearmSticky`): `ReplayOnceSticky`, an excuse that covers every later run of a body once it was cut, holds with `rearmAfterCut`, which `ReplayOnce` catches. So the exact count is what sees it.

## Limits

Each limit is documented in `internal-docs/webhooks-design.md` section 5; `check.sh` shows it.

- **The window** (`window`): a row leaves the dedup window after 24 hours or 500 rows, and the same signed body then runs again (`ReplayEver` breaks). Neither scheme signs a timestamp.
- **A restart** (`crash`, `WebhooksCrash`): a restart after the enqueue and before the row write leaves the row pending; the boot makes it retryable, and a redelivery runs again. `ReplayOnce` allows one more run per cut, on that body in that window.

## What the tests pin

`conformance.test.ts` checks `WHO_MAY` against the route guards (authorizeRoute over a production guard office, both directions) and `RETRYABLE` and `OUTCOMES` against the delivery store. The other copies have server tests:

- the webhook mark: `server/test-support/webhooks-ingress.test.ts` ("delivers a [Webhook] message with the data block to the agent, labelled and durable");
- the re-read after the body read: `server/webhooks/ingress.test.ts` ("a hook deleted while its body streams ...", "a hook disabled while its body streams ...", "a secret rotated while the body streams is the one checked");
- the checks after `prepareAgent`: `server/webhooks/ingress.test.ts` ("room access removed during prepareEnqueue ...", "a hook deleted during prepareEnqueue does not enqueue");
- the new secret on a manager change: `server/test-support/agent-manager-transfer.test.ts` ("gives each webhook that moves a new secret ...");
- the new secret at a member delete: `server/test-support/agent-manager-transfer.test.ts` ("passes every webhook and schedule the member owns turned off, each webhook with a new secret, to the oldest owner").

## What it leaves out

The pause of company sign-in (`formal/company-sign-in`): the hook of a paused owner answers as one that is off. The rule language and the data block (unit tests); the rate limits, except that a limited dispatch ends retryable; a schedule run's own checks (`fire()` and its `limitRefusal`, and the authority model); a member restore (the hooks come back off, with the heir's secret); a write that fails or throws part way (a rotate that throws in `madeRecordsMove` leaves the hook with its old owner and secret, as its comment says); the payload parse; room-limited tokens.
