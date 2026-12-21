# The asks model in TLA+

`Asks.tla` is a model of an agent's asks and the answers to them: a plain ask (to one member, to several, or to the room), its answers (reply, dismiss, postpone, rewrite, and a reply with "... and automate"), the agent's edits and deletes, the member's take-back of a queued answer, and three value requests: a personal secret request, a sudo request and a computer prompt card. TLC checks who may answer, that an ask takes one answer, that an answer goes with the text the member answered, where a secret value or a sudo password goes, and that a deleted ask takes no answer.

## Run it

```
formal/asks/check.sh              # every model, witness and mutant
formal/asks/check.sh AsksMember   # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. The whole run takes about 3 minutes with 4 workers. CI does not run it; the nightly does (formal/README.md).

## What the model holds

- **Who acts:** one agent, its manager `mgr`, a member `mem` of the agent's room, an office owner `own` who is not named, and `out`, who cannot reach the room. Office changes: `mem` loses the room, `own` is demoted, the agent's manager moves (to `mem`, or to `own` when the secret request names `mem`). The agent's token may call every route; the route guards stop it.
- **The secret request** saves into the secrets of the manager who opened it. It names that manager, or (`SecretNamed = "other"`, task 8956535e) `mem`, who holds the value and answers only while that manager still manages the agent.
- **Durable:** the asks store (the plain ask: open, closed or withdrawn, its text version, the rule stage, the rewrite mark, and the mark of an answer on its way), the history record of a closed ask (how it closed, and the entry as it was), the agent's queue and what it has read, the value requests, the secret store and the sudo runs.
- **In memory:** the `delivering` set of `askHandlers` and the answers past the check, first posted, then accepted. A stop loses both.
- **The browsers:** each member's card (the text version and the value request targets it last read) and the answer between the tap and the post. The Inbox holds an answer for `ASK_UNDO_MS` (12.5 s) before it posts it, and posts the body as tapped; the card does not look at a change of the ask in that time, and the Undo line hides the card. A browser that saw the ask close drops the held answer.

| Action                    | Copies                                                                                                                                                                                                                                                                     |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OpenP`                   | `agents.createAsk`                                                                                                                                                                                                                                                         |
| `Refresh`                 | the browser's read of the asks: `askVisibleTo`, `askShownToOwnerAsOther` (the conformance block's `MAY_ANSWER`)                                                                                                                                                            |
| `Tap`, `Flush`            | `commit` and `flush` in ui/log-view/AskCard.tsx: the held body, posted as tapped                                                                                                                                                                                           |
| `Flush` (server side)     | `answerable` up to the first await (the live audience, the rule stage, the version the card showed: `ask_changed`, `ask_busy`, `simplify_pending`), then `delivering.add` and the answer's mark (`sendingAnswer`); the message quotes the entry the check read             |
| `AgentPost`, `AgentValue` | an agent's token on `asks.reply`, and on the save and run routes: only when `ROUTE_CALLERS` admits an agent caller (it admits none; bug `agentAnswers` adds one). The handler reads the userId of the agent's member: the manager, or the owner for an owner's agent       |
| `Accept`, `Refuse`        | `deps.deliver` (`deliverAskAnswer`) resolves: the message is in the queue, or refused: the mark goes (`dropAnswer`) and the ask stays                                                                                                                                      |
| `Close`, `CloseFails`     | `settleAnswer` after the await: the close, `markAutomate` or `requestSimplify` of the marked answer, and the mark's drop, in one write; with limit `writeFail` the write fails and the entry stays open and marked                                                         |
| `Edit`, `EditBusy`        | `agents.editAsk`, `asks.appEdit` and a page's raise by key (`raisePage`: a new page instead while an answer is sent): 409 on a value request, only the rule step at the rule stage, 409 `ask_busy` while `delivering` holds the ask or it is marked; the rewrite mark goes |
| `Delete`, `DeleteBusy`    | `agents.deleteAsk`, `asks.appDelete`, `pager.resolve` and `pager.appResolve`: 409 `ask_busy` while `delivering` holds the ask or it is marked; else the entry goes, its history says withdrawn                                                                             |
| `TakeBack`                | `DELETE /api/agents/:id/queue/:messageId` by the member who answered, then `takeBackAnswer`: it reopens only an ask an answer closed                                                                                                                                       |
| `Read`                    | the agent reads its next message; it can no longer be taken back                                                                                                                                                                                                           |
| `Stop`                    | a server stop and the boot: `settleAtBoot` in `restoreAgents`' `beforeReplay`, which settles a mark whose answer the queue or chat holds and drops any other                                                                                                               |
| `OpenValue`               | `agents.secretRequest` (personal: the manager's secrets) and `agents.sudoRequest` (names the owner)                                                                                                                                                                        |
| `MoveManager`             | `moveToManager`: the old manager's request is withdrawn and opened again with a fresh id for the new manager                                                                                                                                                               |
| `Save`, `Run`, `Decline`  | `secretRequests.save`, `sudoRequests.run`, their declines: the request by the id the card posts, `askVisibleTo` (sudo: an office owner, route and handler), then the close                                                                                                 |
| `TryValue`                | the same from a card the server no longer admits                                                                                                                                                                                                                           |
| `ValueText`               | a reply, dismiss, postpone or rewrite on a value request: 409 `secret_request` or `sudo_request`, unless the bug                                                                                                                                                           |
| `EditValue`               | only with bugs `editValueAsk` (a secret's hosts) and `editSudoAsk` (a sudo command): an edit of a value request answers 409                                                                                                                                                |
| `WithdrawValue`           | `agents.deleteAsk` on a value request                                                                                                                                                                                                                                      |
| `LoseAccess`, `Demote`    | the member loses the room; the owner becomes a member                                                                                                                                                                                                                      |

## Properties

- `OnlyNamed`: every answer, save, decline or run the server took came from a member the ask names (a room ask: who reaches the room and shows it) or, on a plain ask, an office owner; on a secret request only the member it names, while the manager whose secrets it fills still manages the agent; on a sudo request only the owner it names while still an owner; always while they reach the agent's room (but a computer card, which only its member answers, on its own route, room or not); never from an agent or an API token.
- `AnswerOnce`: at most one answer of the plain ask reaches the agent (a rule decline after an answer with automate is not a second answer; an answer taken back from the queue never reached it), and a value request takes one save, decline or run.
- `NoOldTextAnswer`: an answer quotes the text the member answered (`NoStaleQuote`), never closes or marks a newer text (`NoCloseNewer`), and the rule stage stays on the text that was answered (`RuleOnAnswered`).
- `ValueOnlyItsRequest`: a secret value goes only where the card it was typed into said (the manager's secrets, the hosts), a sudo password only to a run of the command its card showed, and neither ever reaches the agent's messages.
- `DeletedTakesNone`: no answer is taken, or reaches the agent, after the agent's delete of the ask returned.
- `NoWithdrawnReopen`: a withdrawn ask never opens again.
- `CardClosedByOffice`: no agent closes a computer card; only its member's answer or the office does.

## Models

| Model             | What differs                                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `AsksMember`      | a plain ask to the manager; `mem` and `own` try to answer it too; every kind of answer; take-back; `mem` loses the room |
| `AsksSeveral`     | an ask to `mgr` and `mem`; `mem` loses the room                                                                         |
| `AsksRoom`        | a room ask; `own` hides the room; `mem` loses it                                                                        |
| `AsksValues`      | a secret request to the manager, a manager move, a sudo request, a demote                                               |
| `AsksValuesNamed` | `AsksValues` with a secret request that names `mem`; the move goes to `own`                                             |
| `AsksRace`        | edits and deletes at any time against held and in-flight answers                                                        |
| `AsksRaceRewrite` | `AsksRace` with rewrite requests only                                                                                   |
| `AsksStop`        | a server stop between the accepted answer and the close, then the boot                                                  |
| `AsksWriteFail`   | the close's write fails: a limit; the ask stays busy until the boot                                                     |
| `AsksComputer`    | a computer prompt card to the manager; `mem` and `own` try to answer it; `mem` loses the room, `own` is demoted         |

`AsksSeveral` and `AsksRoom` have the same state count: once `own` hides the room, the two have the same shape.

**Tokens.** An API token only narrows what a browser session of its member may answer (an `ASSUME` checks that every token row of `MAY_ANSWER` has its session row), so the model checks sessions.

**Edit timing.** In the models that hold, the agent edits or deletes only when no answer is held or past the check, and a member taps only on a card that shows the current text (`EditTiming` and `DeleteTiming` "quiet"). `AsksRace` and `AsksRaceRewrite` drop the restriction ("any"): there the version check and the `ask_busy` refusals keep an answer on its text. Mutant `editAtRuleStage` dies under it.

## Answers

Reply, dismiss and postpone take the same path and close the ask; the model keeps them apart for the witnesses. A rewrite does not close: it marks the ask, and the agent's next edit clears the mark. A reply with automate puts the ask at its rule stage; there, only a dismiss passes, as a rule decline, and closes it. The rule step itself and a rewrite with words at the rule stage (a change of the rule) are out.

## Witnesses

Each branch has a witness, a property that must be violated in its model (`check.sh`): each closing answer, a rewrite then an edit then an answer to the new text, an answer with automate then a rule decline, an owner's answer to another member's ask, a second member's answer, an answer refused as busy, an answer refused at delivery and given again, a take-back that reopens the ask, a delete, a member who lost the room, a secret save, a save after a manager move, a sudo run, a decline, a value answer the server refuses, an answer refused for an older text, an edit and a delete refused while an answer is sent, a take-back that leaves a withdrawn ask closed (`AsksStop` with `noDurableMark`: with the mark, no answer to a withdrawn ask is left in the queue), a boot that closes an ask whose answer the agent has and one that frees an ask whose answer never went (`AsksStop`), and an answer refused while the ask's mark waits after a failed write of the close (`AsksWriteFail`).

## Mutants

| Bug                 | What it puts back                                                                                                                                                                                                   | Caught by                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `agentAnswers`      | `ROUTE_CALLERS` admits an agent on `asks.reply` and on the save, run and card answer routes (it answers as its manager); in `AsksMember`, `AsksValues` and `AsksComputer`                                           | `OnlyNamed`                             |
| `ownerAgentSudo`    | `ROUTE_CALLERS` admits an office owner's privileged agent on `sudoRequests.run` (it runs as the owner the request names)                                                                                            | `OnlyNamed`                             |
| `noReachCheck`      | the answer check does not read room access live                                                                                                                                                                     | `OnlyNamed`                             |
| `roomOwnerOther`    | `askShownToOwnerAsOther` admits a room ask: an owner who hides the room answers it                                                                                                                                  | `OnlyNamed`                             |
| `ownerOtherOnValue` | the save, decline, run and card answer routes also admit `askShownToOwnerAsOther` (`AsksValues`, `AsksComputer`) (the server's own refusal of a value request in it is equivalent code: those routes never call it) | `OnlyNamed`                             |
| `sudoNoLiveOwner`   | a sudo answer reads the owner role from when the request opened                                                                                                                                                     | `OnlyNamed`                             |
| `noBusy`            | no `delivering` set and no mark                                                                                                                                                                                     | `AnswerOnce`                            |
| `ruleReply`         | a reply passes at the rule stage                                                                                                                                                                                    | `AnswerOnce`                            |
| `secretReply`       | `answerable` does not refuse a secret request                                                                                                                                                                       | `ValueOnlyItsRequest`                   |
| `sudoReply`         | `answerable` does not refuse a sudo request                                                                                                                                                                         | `ValueOnlyItsRequest`                   |
| `moveKeepsId`       | a manager move keeps the request id and gives it the new target (`AsksValuesNamed`)                                                                                                                                 | `ValueOnlyItsRequest`                   |
| `editValueAsk`      | an edit of a secret request (no `prev.secret` refusal) changes its hosts after the card was drawn                                                                                                                   | `ValueOnlyItsRequest`                   |
| `editSudoAsk`       | an edit of a sudo request (no `prev.sudo` refusal) changes its command after the card was drawn                                                                                                                     | `ValueOnlyItsRequest`                   |
| `editAtRuleStage`   | an edit at the rule stage changes the text that was answered                                                                                                                                                        | `NoOldTextAnswer`                       |
| `answerClosed`      | the answer check takes a withdrawn entry                                                                                                                                                                            | `DeletedTakesNone`                      |
| `noAnswerVersion`   | the answer check does not compare the version the card showed (gap 1 before task 41d23a98); also with "... and automate"                                                                                            | `NoStaleQuote`, `RuleOnAnswered`        |
| `editInFlight`      | the edit does not look at `delivering` (gap 2); in `AsksRace` and, for a rewrite request, `AsksRaceRewrite`                                                                                                         | `NoCloseNewer`                          |
| `deleteInFlight`    | the delete does not look at `delivering` (gap 3)                                                                                                                                                                    | `DeletedTakesNone`                      |
| `takeBackWithdrawn` | `takeBackAnswer` reopens whatever closed the ask (gap 4): with `noDurableMark`, after a stop and a delete in `AsksStop`, and with `deleteInFlight` in `AsksRace`                                                    | `NoWithdrawnReopen`, `DeletedTakesNone` |
| `computerToken`     | the guards admit an API token on `asks.computerAnswer`                                                                                                                                                              | `OnlyNamed`                             |
| `computerReply`     | `answerable` does not refuse a computer card: a reply closes it and reaches the agent as text                                                                                                                       | `ValueOnlyItsRequest`                   |
| `editComputerAsk`   | an edit of a computer card (no `computer_prompt` refusal) changes its app after the card was drawn                                                                                                                  | `ValueOnlyItsRequest`                   |
| `computerWithdraw`  | the agent's delete closes a computer card                                                                                                                                                                           | `CardClosedByOffice`                    |
| `noDurableMark`     | the answer's mark is memory only (gap 5): after a stop in `AsksStop`, and after a failed write of the close in `AsksWriteFail`, the ask takes a second answer                                                       | `AnswerOnce`                            |

## Gaps

TLC found five gaps, and they are fixed. They are mutants now. Task 41d23a98 fixed gaps 1 to 4 (`noAnswerVersion`, `editInFlight`, `deleteInFlight`, `takeBackWithdrawn`): an answer to the old text reached the agent with the new text, an edit or a delete during the delivery took the answer, and a take-back reopened a withdrawn ask. The fix: the answer's post names the version its card showed (the ask's `updatedAt`) and `answerable` refuses 409 `ask_changed` when the ask changed, before its first await; the edit and the delete refuse 409 `ask_busy` while `delivering` holds the ask; `takeBackAnswer` reopens only an ask that an answer closed. In the model the version moves only on an edit; the code also moves it on a rewrite mark, an answer with automate and a take-back, so it refuses more, never less.

Task 3d7c839e fixed gap 5 (`noDurableMark`): a server stop between the delivery and the close left the ask open with its answer in the agent's queue, and a second answer reached the agent too; a failed write of the close (the limit `writeFail`) did the same. The fix: the store writes the answer's mark, with the change the answer makes, before the delivery, and the ask is busy while it carries one. The agent's acceptance runs the change and drops the mark in one write; a refusal drops it. At boot, before any message moves, the mark is settled when the agent's queue or chat holds the answer (by its id on the message) and dropped otherwise. After a failed write, the ask stays busy until the boot.

## Conformance

`conformance.test.ts` compares the spec's conformance block with the server. `ROUTE_CALLERS` is who the route guards admit to the answer, save, decline, run and card answer routes, through the real route declarations. `CARD_ANSWER_ROUTES` is the answer routes that answer a computer card; every other one refuses it. `MAY_ANSWER` is who may answer each kind of ask, by role, room access, view and token rooms, through the real handlers (`asks.reply`, and the secret and sudo declines), and it must equal the server's answer both ways. The model reads `MAY_ANSWER` for its plain ask and its value requests, and `ROUTE_CALLERS` for the sudo run. The Inbox's hold (`ASK_UNDO_MS`) is the UI's; the model does not depend on its length.

## Left out

- Messaging reply drafts: their answer path is the messaging routes model's (task e7548a11).
- Step asks that close by their reconcile (`store.remove`), and the reply a command run sends (a reply with its mark, as a member's).
- The box password of the os-user step (`asks.runAction`), pass-on cards, app secret requests, variable and MCP server requests, and the Discord bot request: its connect is the one await in a save, and it marks the request busy (`request_busy`); it is personal to the manager and gives no value to another target.
- `simplify/undo` and the member's change of an ask's priority (`asks.setPriority`): they close nothing and carry no value, and a priority change keeps the ask's text and version.
- Paged asks and their ack.
- The sudo run's own stages (sudo's checks of the password, the run, a restart during it): the [sudo model](../sudo/README.md) has them. Here a run is one step.
- A kept app's secret request after a manager move (`MAY_ANSWER`'s `secretPersonalOtherMoved` rows are checked by the conformance test, not by the model: in the model a move always withdraws the request).
