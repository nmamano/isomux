# The messaging routes model in TLA+

`MessagingRoutes.tla` is a model of messaging routes (WhatsApp, Discord and Telegram). A member routes a chat or a Discord place to an agent. Outside messages go to that agent. The agent's reply is a draft that waits for the member's Send, or it goes out at once on a route whose Send step is off. Around this, routes change, agents are killed, revived and moved, and members are removed and restored. TLC checks the properties below:

- An outside message reaches only the agent of the live route, marked as outside data.
- A draft goes out only after its member's own Send, with the text and the files the card showed, once, and only on its own live route and chat.
- A Postpone, a Rewrite, a Don't send, a withdrawal or a route removal sends nothing.
- Only the member takes the Send step away.
- On Discord, a delivery never passes a message that people posted while the office was down, unless the delivery says that messages are missing.

`TelegramPoll.tla` is a second, small model: the Telegram poll loop, its read position and its seen list while a member changes the bot or company sign-in pauses the member. TLC checks that the new bot's messages and those of the pause reach the agent, each one once ([below](#the-telegram-poll-model)).

`MessageChange.tla` is a third, small model: an agent's edit or delete of a message it posted on its Discord or Telegram route. TLC checks that an agent changes only its own message, with the Send step only after its member's press, and as the card showed ([below](#the-message-change-model)).

`DiscordServers.tla` is a fourth, small model: what the office knows of a Discord server over the bot's sessions. TLC checks that a member's Send closes the draft for its server only when the bot is not in that server ([below](#the-discord-servers-model)).

The first model copies these parts of the code:

- the reply and the answer of `server/messaging/replies.ts`, `server/whatsapp/replies.ts`, `server/discord/replies.ts` (with `placeOf`) and `server/telegram/replies.ts`;
- the live check, `checkAgent` and the dead mark of `server/whatsapp/routes.ts`, `server/discord/routes.ts` and `server/telegram/routes.ts`;
- the burst and the flush of `server/whatsapp/inbound.ts` and `server/discord/inbound.ts`, the start of the Discord catch-up in the supervisor's `onEvent` in `server/discord/supervisor.ts`, and the two route lookups of `server/telegram/inbound.ts` with the supervisor's `routeOf` and `send` in `server/telegram/supervisor.ts`;
- the bridge's send map in `server/whatsapp/bridge/bridge.ts`;
- in `server/routes/handlers/asks-answer.ts`: `draftAnswerer`, `answerDraft`, `sendAnswer` and the check of the delivering lock in `answerable`; the lock itself is in `asks-context.ts`; in `asks.ts`, the withdraw (`agents.deleteAsk`), which waits for the lock;
- the member removal and restore in `server/office-users-routes.ts`, with what they call: `unlink` of the WhatsApp supervisor, `removeRecord` of the Discord supervisor, `disconnect` of the Telegram supervisor, `removeMemberDir`, `removeDiscordMember`, `removeBot` and `restoreArchivedFiles`.

`sources.json` lists them. A handler that is an entry of a returned object has no name that the manifest can hash, so the manifest lists the function around it (`askHandlers`, `createUsersRoutes`, `createTelegramSupervisor`). Any change in those functions starts a drift task.

## Run it

```
formal/messaging/check.sh              # every model, witness, mutant, gap, limit and hold
formal/messaging/check.sh MRDraftsWa   # one model (a .cfg name)
```

A cfg whose name starts with `TP` checks `TelegramPoll.tla`, `MC` checks `MessageChange.tla`, `DS` checks `DiscordServers.tla`, and `MR` checks `MessagingRoutes.tla`. It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS`, `TLC_HEAP` and `TLC_DISK_MB` work as in the other models. The whole run takes about 1 hour 45 minutes with 6 workers, by the load on the machine. CI does not run it. `conformance.test.ts` runs in the normal test suite.

## What the model holds

- **The office:** member m owns the routes. m is an office owner only in `MRMembersOwnerWa`. Office owner o is the heir. Agent a1 is m's, a2 is o's. c1 and c2 are chats, or text channels on Discord. Route slot r1 starts on c1 to a1 with the Send step on. On Discord it is a category that covers c1 and c2. Slot r2 is free: the chat added again after a removal.
- **The live check:** a route's agent is gone, is not the member's (unless the member is an office owner), or is at Chat stop. The check and the mark below are one function. A kill, a new manager and Chat stop mark the agent's routes dead at once: the agent manager fires `onAgentFitChanged`, and the office runs `checkAgent` on every member's routes to that agent. A check at a flush, a reply, a Send or the routes list also marks a route. Only a route update clears the mark. The model does the same.
- **Inbound:** a message is counted while a live, unmarked route takes its chat. The burst flushes later to the route that takes the chat then, after a check. On WhatsApp a burst whose lines have files waits for them before the flush, at most a minute: in the model that is time before the flush. On Discord the gateway can drop, and the office can stop (see "The Discord catch-up"). Telegram has no burst: the count is the first lookup of the chat's route, and the flush is the second lookup, after the download of the message's file. A late update comes with the next poll, as a later count.
- **The Discord catch-up:** Discord sends READY first and the server list (`GUILD_CREATE`, with the channels and the active threads) after it. Between them the office knows no place: a live message or a burst that flushes is dropped, and the cursor stays. The server list holds each covered chat and reads it. A held chat does not flush. A read that fails leaves a note, which ends with the delivery that says it, or with a later complete read. A second READY ends the feeding of a read that still runs; its hold goes when that read ends. At READY and at the office stop the cursor moves over what was seen live, but not on a chat that is held or has a note. An office stop flushes the other chats first.
- **Replies:** a reply's text in the model stands for all it carries, its files too. They are copied into the agent's files when the reply is made, a draft carries the copies as the files its card shows, and the Send posts those copies, so a file is one more part of the text that cannot change. On WhatsApp the bridge sends the text and each file as its own message, and a retry of the same Send resumes at the first part that did not go out; a send that failed after some parts went out is an answer not known (see `SendOnce`). The route guard (`REPLIERS`), then the order of `reply()`: the agent's own route, the live check, the mode (`REPLY_BY_MODE`). In "ask" mode the reply becomes a draft. "direct" and "bot" send at once, and "read" refuses. On Discord, a reply or a Send to a thread the bot does not know (the gateway lists only active threads) first looks it up over REST; every check then runs on the route as it is after the lookup, so the model treats the lookup as time before the reply and a covered thread as its parent channel.
- **Answers:** six kinds of caller, the member's and o's: session, API token, privileged agent, standard agent, schedule run, app. Every answer (`SEND_ANSWERS`) goes through the delivering lock. A Send re-checks the draft's route as it is at that moment (`SEND_AFTER`). On Discord, the place check reads the dead mark: `forPlace` skips dead routes. A send ends as ok, failed, or no answer in time (it went out or it did not). Right before the reply leaves, the draft is marked "may have gone out". Only a known failure clears the mark, and only a mark that this Send set. A later answer that sends nothing then tells the agent that the reply may have gone out, or that it went out when `ask:<id>` is in the sent ring. The delivery of the answer to the agent can be refused (a usage cap, a full queue). The ask then stays open and marked, and nothing is told. For an answer that sends nothing, or that says again that the reply went out, this changes nothing, so the model leaves it out. The sent ring (`ask:<id>`) is on disk. In the race models its write after a send can fail (family `disk`): the office then keeps the key in memory (`server/messaging/sent-ids.ts`) until it restarts, and the send is still ok. The code's next write also saves the waiting keys; the race models have one draft, so the model leaves that out. The WhatsApp bridge remembers the ask ids it sent, and Discord remembers the nonce. Telegram remembers no send. The agent can withdraw an open draft, and the withdrawal waits for the lock.
- **Route changes** by the principals in `WHO_MAY`: the agent, the mode (the Send step), the prefix, and a removal. A messaging-route step ask is a second way to make a change: any agent proposes it, and only the member applies it. On Discord and Telegram the member's privileged agent and its app may also change a route (limit delegate). On Discord a channel can stop going to the route.
- **Agents:** a kill, a revive (same id and manager), a new manager, Chat stop.
- **Member removal**, as `office-users-routes.ts` runs it: m's agents go to the heir, then the messaging state goes (routes, bursts, the bridge and the bots), then the record. The removal can be refused after some agents went over, when an agent's move is refused: in the model that is a new manager for those agents (`Transfer`) and no removal. A restore brings back the record and the agents the heir still has, but not the routes: the removal deleted the member's WhatsApp, Discord and Telegram folders. An old draft is then refused at Send.

| Model                | Families                           | Limits                         | Distinct states | Time                |
| -------------------- | ---------------------------------- | ------------------------------ | --------------- | ------------------- |
| `MRInboundWa`        | in, reply, admin, agents           |                                | 30,432          | 1 s                 |
| `MRInboundDc`        | in, reply, admin, agents           |                                | 91,914          | 5 s                 |
| `MRCatchUpDc`        | in, gateway, agents                |                                | 85,980          | 4 s                 |
| `MRCatchUpRoutesDc`  | in, gateway, admin, agents         |                                | 825,933         | 32 s                |
| `MRCatchUpMembersDc` | in, gateway, members, agents       |                                | 705,968         | 21 s                |
| `MRDraftsWa`         | reply, drafts, admin, agents       |                                | 11,338,571      | 8.7 min (4 workers) |
| `MRDraftsDc`         | reply, drafts, admin, agents       |                                | 55,458,952      | 26 min              |
| `MRDelegateDc`       | reply, drafts, admin, agents       | delegate                       | 77,471,442      | 57 min              |
| `MRRaceWa`           | reply, drafts, admin, agents, disk | inFlight, restart              | 4,479,474       | 3 min (4 workers)   |
| `MRRaceDc`           | reply, drafts, admin, agents, disk | inFlight, restart, nonceWindow | 12,831,784      | 8.1 min (4 workers) |
| `MRMembersWa`        | in, reply, drafts, members, agents |                                | 470,125         | 7 s                 |
| `MRMembersDc`        | in, reply, drafts, members, agents |                                | 1,308,871       | 41 s                |
| `MRMembersOwnerWa`   | in, reply, drafts, members, agents | (m is an office owner)         | 514,484         | 12 s                |
| `MRInboundTg`        | in, reply, admin, agents           |                                | 31,248          | 1 s                 |
| `MRDraftsTg`         | reply, drafts, admin, agents       |                                | 19,837,599      | 5.4 min             |
| `MRDelegateTg`       | reply, drafts, admin, agents       | delegate                       | 28,642,663      | 7.3 min             |
| `MRRaceTg`           | reply, drafts, admin, agents, disk | inFlight, restart              | 2,365,830       | 8.4 min (1 worker)  |
| `MRMembersTg`        | in, reply, drafts, members, agents |                                | 606,287         | 6 s                 |

Bounds: 2 outside messages (3 in `MRCatchUpDc`), 1 or 2 replies, 1 or 2 drafts, 3 send tries per draft, and 2 to 4 office changes per behaviour (1 in `MRCatchUpDc`). Only the three catch-up models have the drops and the office stops (`gateway`), and only they check `NoSilentSkip`: with replies and drafts too, the states are too many to finish.

## What it proves

| Property                | What it says                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OutsideMarked`         | An outside message reaches its agent inside the data block, as a messaging sender.                                                                                                                                                                                                                                               |
| `OnlyRoutedAgent`       | It reaches only the agent of the live route that takes its chat at the flush. The agent is alive and fits, and the member's removal has not reached the messaging step.                                                                                                                                                          |
| `NoSilentRevive`        | A route whose agent stopped fitting delivers and sends at once again only after a route update.                                                                                                                                                                                                                                  |
| `NoSilentSkip`          | On Discord, a delivery moves a chat's cursor past a message that people posted while the office was down only when the catch-up read that message, or when the delivery notes that messages are missing.                                                                                                                         |
| `OnlyMemberAnswers`     | Only the draft's member answers it, from a session.                                                                                                                                                                                                                                                                              |
| `SendAfterPress`        | A draft goes out only after that member's Send.                                                                                                                                                                                                                                                                                  |
| `ExactText`             | The text that goes out is the text the card showed, and the files the card showed. The prefix is read at Send time and set only by the member (see `NoDelegatedSend`).                                                                                                                                                           |
| `SendOnLiveRoute`       | At the Send, the draft's own route exists, still goes to the draft's agent, fits, replies (not read only), and covers the draft's channel.                                                                                                                                                                                       |
| `OnlyRoutedChat`        | It goes to that route's chat or covered channel.                                                                                                                                                                                                                                                                                 |
| `SendOnce`              | A draft goes out at most once. The exceptions are for that draft only: a restart cut its send or lost its key that was only in memory (WhatsApp, Telegram; on Discord only when its nonce window ended too), Discord's nonce window ended after a send whose outcome is not known, or on Telegram a send's outcome is not known. |
| `WithdrawnSendsNothing` | No send goes out after the agent withdrew the draft.                                                                                                                                                                                                                                                                             |
| `ClosedSendsNothing`    | A draft closed before any Send of it started never goes out.                                                                                                                                                                                                                                                                     |
| `DirectOnlyWhenOff`     | A reply goes out at once only on a route whose Send step is off.                                                                                                                                                                                                                                                                 |
| `OnlyMemberChanges`     | Only the member's session (or a step ask the member applied) changes or removes a route, and on Discord and Telegram also their privileged agent and its app (security audit 4.9, 4.10).                                                                                                                                         |
| `NoDelegatedSend`       | No reply goes out on a Send step or a prefix that a delegate (the privileged agent or its app) set. Broken by the limit "delegate".                                                                                                                                                                                              |
| `AgentToldTruth`        | The agent reads "Not sent" only when nothing went out.                                                                                                                                                                                                                                                                           |
| `WentToldTruth`         | The agent reads "Went out" only when the reply went out.                                                                                                                                                                                                                                                                         |

`SEND_AFTER` binds the Send re-check to the code: an `ASSUME` evaluates the model's re-check after each change in the table, and TLC stops before it starts if one gives another answer.

## Findings

All fixed:

- **`catchupAtReady`, fixed in task babd3421.** The Discord catch-up ran at READY, on an empty server list, so it read no text channel. The next live message moved the cursor past what people had posted while the office was down. Now it runs when the server list arrives. The mutant `catchupAtReady` puts the old start back, and `NoSilentSkip` breaks on it. The mutants `noHold`, `forceFlush`, `silentFail`, `noteLost`, `seenHeld`, `seenNoted` and `oldReleases` take away one rule of the catch-up each.
- **`lazyDead`, fixed in task d6e8b37e.** A route whose agent was killed (or moved to another manager, or went to Chat stop) and then came back delivered again only if no check ran meanwhile. Now the change marks the route dead at once. The mutant `lazyMark` puts the old behaviour back, and `NoSilentRevive` breaks on it. The witness `W_MarkedAtChange` shows the mark set before any message or reply.
- **`toldNotSent`, fixed in task 6f8bf5b4.** After a Send got no answer in time (504, "may have gone out"), the ask stayed open. A later Don't send, Postpone or Rewrite, or a Send that the route then refused, told the agent "Not sent", but the first try may have gone out. Now the 504 marks the draft, and those answers say that the reply may have gone out. The witness `W_Maybe` shows the new answer.

- **`sentNotTold`, fixed in task 9bc398c2.** A Send went out with no 504, but the agent did not get "Sent", so the ask stayed open with no mark. This happened when a restart cut the send, when the agent was killed while the Send was on its way, when the delivery of "Sent" to a live agent was refused (a usage cap, a full queue), or when the answering mark could not be written before that delivery. A later Don't send, Postpone or Rewrite told the agent "Not sent". Now the draft is marked before the reply leaves, and only a known failure of that Send clears the mark. Task 8f46c893 then tells the member that the reply went out, which is out of the model. With `ask:<id>` in the sent ring, the agent reads "Went out". `WentToldTruth` checks it, the mutant `wentWithoutRing` (the mark alone gives "Went out") breaks it, and the witness `W_Went` shows it. The early mark still matters for a restart, which cuts the send before `ring.add`. The mutant `noEarlyMark` puts the old behaviour back and breaks `AgentToldTruth` on the restart models. On the other triggers the sent ring answers, and the hold `earlyMarkOnlyForRestart` shows it. The mutant `clearNotMine` clears a mark that an earlier Send set, and `AgentToldTruth` breaks on it too. The witness `W_DeliverRefused` shows a refused delivery with no kill.
- **`staleRoute`, fixed in task ee00e85a.** On Telegram, a message with a file went to the route of the first lookup, after the download of the file. A route update to another agent, a route removal, a new manager, Chat stop or the member's removal during the download left the message and the file with an agent that the route no longer reached. Now the route is looked up and checked again after the download, and the file is saved for that route's agent. The mutant `staleRoute` puts the old behaviour back, and `OnlyRoutedAgent` breaks on it in `MRInboundTg` and `MRMembersTg`.
- **`failedWriteThrows`, fixed in task e7402e43.** A reply went out, and the write of its key to the sent ring failed (a full disk). The member saw an error and the ask stayed open. On Telegram a second Send posted the reply again; on WhatsApp after a bridge restart, and on Discord after the nonce window. Now the send is ok and the office keeps the key in memory. The mutant `failedWriteThrows` puts the old behaviour back, and `SendOnce` breaks on it in the three race models. The mutant `unsavedForgotten` closes the ask but keeps no key: when the agent cannot be told, the ask stays open, and a second Send posts again.

The model found no case where a reply goes out without the member's Send, to another chat, or after a Postpone, a Rewrite or a removal that came before the Send.

## How the properties are judged

Each forbidden step leaves a tag. A tag is judged by a truth that is written apart from the guard that should prevent the step. `RouteOk` spells out the live route (agent alive, the member's or an office owner's route, not at Chat stop, member not being removed) apart from the guard copy `Problem`. `MembersOwnTap` spells out the member's own session apart from `Answerer`, and `ActsForMember` spells out the documented principals apart from `WHO_MAY`. Then a defect in a guard cannot move its truth with it. The live check and the mark at a change are one function (`ProblemIn`), so a mutant that takes a term out of the check takes it out of the mark too. The flush's own check is a backstop behind the mark. Its mutant `noFlushCheck` also takes the mark away (`lazyMark`), and the hold `flushCheckBehindMark` shows that the model has no agent change that the mark misses. The mutants `noKillCheck`, `ownerNotChecked` and `chatStopIgnored` take a term out of `Problem`, and each one breaks `OnlyRoutedAgent`. `ownerNotChecked` and `chatStopIgnored` also break `SendOnLiveRoute`. `noKillCheck` does not, because `answer()` checks that the agent exists apart from the route check, as the model does.

The route records who last set its mode and who last set its prefix. A reply at once is tagged when a delegate set either one. A draft's Send is tagged only for the prefix, because a draft's Send ignores the mode (except read only).

## Runs that must hold

- `flushCheckBehindMark`: with the flush's check off, every property holds, because the mark covers every agent change in the model.
- `noDeliveringLock` (WhatsApp and Discord): with the delivering lock off, two Sends of one draft at once still send it once. The bridge's send map and Discord's nonce answer the second one. The lock is not what keeps `SendOnce` there. On Telegram it is: the mutant `noDeliveringLockTg` sends twice. The lock also keeps `WithdrawnSendsNothing`: the withdrawal waits for it, and the mutants `withdrawNoLock` show a send that goes out after a withdrawal without it.
- `earlyMarkOnlyForRestart`: in `MRDraftsWa` (no restart), `AgentToldTruth` holds without the early mark, because a reply that went out is in the sent ring or marked by its 504. `MRDraftsDc` gives the same result. The run costs 25 minutes, so `check.sh` leaves it out.
- `restartDc`: on Discord a restart with a Send on its way does not send twice, because Discord keeps the nonce.

## The Telegram poll model

`TelegramPoll.tla` copies the loop of `server/telegram/transport.ts`, the hand-over and `updateKey` of `server/telegram/inbound.ts`, `boot`, `connect`, `disconnect`, `pause`, `resume` and `mayHandOver` of `server/telegram/supervisor.ts`, and when `followPause` of `server/company-sign-in/office-checks.ts` calls the pause and its end. The chat's route exists at every step: `MessagingRoutes.tla` has the route rules.

- **Telegram** keeps the updates of each bot until a poll asks from a higher position, then forgets the lower ones. It ends an open poll of a bot when another poll of that bot starts. It numbers private messages per bot, and the posts of a supergroup once for all bots (`KEY_SCOPE`).
- **The loop** polls, gets a batch, looks at each message, downloads its file, looks again and hands it over. Then it writes the position.
- **The member** connects another bot or the same one again, and disconnects, at any step. A replaced loop that holds a batch goes on: it hands the batch over when another bot took its place, and leaves it to the new loop when the bot is the same.
- **The office** restarts at any step, also between the two writes of a connect.
- **A pause** of company sign-in shows at the hand-over first (`paused()`); `pause()` ends the loop later, or never when the pause ends before. From the first moment no message goes out. A loop that kept a message back writes no position, so its next poll, or the loop that starts after the pause, gets the batch again. A connect waits for the end of the pause, a disconnect does not, and a restart in the pause starts no loop.

| Model      | Private messages per bot | Changes | Pauses | Loops at once | Distinct states | Time  |
| ---------- | ------------------------ | ------- | ------ | ------------- | --------------- | ----- |
| `TPChange` | 1                        | 3       | 0      | 4             | 4,423,124       | 43 s  |
| `TPBatch`  | 2                        | 2       | 0      | 3             | 2,762,144       | 28 s  |
| `TPPause`  | 1                        | 1       | 2      | 4             | 10,625,401      | 3 min |

A change is a connect, a disconnect or a restart. Each model has 2 bots and 1 supergroup post that both get. `TPChange` with 2 private messages per bot also passed (103,067,237 states, 22 minutes), and `TPPause` with 2 changes and 1 pause (15,850,117 states, 4 minutes); `check.sh` leaves both out.

| Property                 | What it says                                                                                 |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| `NoneForgotten`          | Telegram forgets no message that no agent got.                                               |
| `HeardOnce`              | A message reaches the agent at most once between two disconnects.                            |
| `NothingAfterDisconnect` | After a disconnect, the old loop hands nothing over.                                         |
| `OnePoll`                | No two polls of one bot are open. Telegram would end one with a 409, and the bot would stop. |
| `NothingWhilePaused`     | No agent gets a message while the member is paused.                                          |

Each fault that task 7826d9bd fixed is a mutant:

- `retiredWrites`: a replaced loop writes its position over the new bot's. The new bot then asks only for later messages, and Telegram forgets the ones before.
- `keyNoBot`: the seen list does not name the bot, so the first private messages to the new bot look like repeats.
- `retiredPolls`: a replaced or disconnected loop polls again.
- `noSecondLook`: two loops that download the same message both hand it over.
- `noDisconnectCheck`: a loop hands its batch over after the disconnect.
- `botFirst`: a connect writes `bot.json` before the position, and a restart between the two leaves the new bot with the old position.

The mutants of the pause: `pauseSkips` (the loop writes its position past a message that it kept back), `noPauseCheck` (the hand-over does not ask for the pause) and `resumeStarts` (the end of a pause starts a loop also when `pause()` never came). The witnesses `W_KeptOver` and `W_KeptResumed` show a message that a pause kept back and that the agent gets after it, for a pause that ends before `pause()` and after it. `server/telegram/supervisor.test.ts` ("telegram: a pause of the member") pins the same cases on the code.

`botInSharedKey` is the opposite mistake: with the bot in a supergroup's key, a post that both bots got arrives twice. The hold `oldLoopKeeps` lets a replaced loop of the same bot hand over too. Every property holds, because the seen list keeps it to one. The code still leaves the message to the new loop, because the old token may be revoked, and then the old loop cannot get the file. The model has no files that fail; `server/telegram/bot-change.test.ts` pins that case.

Limits:

- A basic group that holds both bots numbers its messages per bot. A message that the old bot handed over and that still waits for the new bot arrives twice, and nothing in the two updates links them. The model has no such group.
- An office restart during the last batch of a replaced bot, or a change to another bot right after the same bot was connected again, leaves that batch at Telegram with the old bot. It arrives when that bot is connected again within the time that Telegram keeps updates.
- A disconnect deletes the position and the seen list. A bot connected again after it can repeat a message that Telegram still holds.
- Telegram keeps updates for a limited time, so a longer pause loses its oldest messages. The model has no clock.
- How Telegram numbers messages comes from its API documentation. The answer of the real Bot API to a position that is too high was not tried.

## The message change model

`MessageChange.tla` copies the flow of `server/messaging/changes.ts` for both apps, and the list of posted messages of `server/messaging/posted.ts`. There is one route. Agent a1 posted message m1 on it and agent a2 posted m2, each while the route was its own. How a post goes out is in `MessagingRoutes.tla`.

- **The checks** run at the call and again at the press: the route is the agent's, live and not read only; the message is in the list as the agent's own; the route covers the message's chat (`home`). A press also needs the message to be as the card showed it. A place that needs a lookup in Discord is checked after it, so the model has one step for both.
- **The list** saves an edit's new text as pending before the call. The app's answer then sets the text, takes the pending text back, or takes the message off the list. A write can fail. After no answer the text stays pending.
- **The app** does the change, refuses it, or says that the message is gone. Its answer can get lost before or after it did the change.
- **Around it** the route goes to another agent, changes its mode, dies or loses the chat, and the office restarts with changes on their way.

| Model     | Cards | Tries | Route changes and restarts | Distinct states | Time |
| --------- | ----- | ----- | -------------------------- | --------------- | ---- |
| `MCCards` | 2     | 2     | 1                          | 89,190          | 1 s  |
| `MCNow`   | 1     | 3     | 2                          | 396,603         | 3 s  |

| Property      | What it says                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------- |
| `OnlyOwn`     | An agent changes only a message that it posted.                                                      |
| `OnLiveRoute` | A change leaves only on the agent's own live route that can answer, in a chat that the route covers. |
| `AfterYes`    | With the Send step on, no change leaves without the member's press.                                  |
| `AsShown`     | At the press, the message shows one of the texts on the card, or it is gone.                         |
| `ListIsTrue`  | A message that is in the app and on the list shows the text of the list or a pending one.            |
| `NotIsTrue`   | The agent reads "Not edited" or "Not deleted" after a no only when no press changed the message.     |

Each mutant takes one rule away: `noAuthor` (whose message it is), `noAsk`, `noCheckAtPress`, `noPlaceCheck`, `noTextCheck`, `noWriteAhead`, `noLock` (one change of a message at a time), `noMark` (the "may have gone out" mark) and `refusedDropsAll` (a refused edit also forgets the text of an earlier edit with no answer).

Limits: a change that has left goes through even if the route changes before it arrives, as a Send does (inFlight). The model has no cap, no text length, no change of the bot and no person who deletes the message in the app; `server/messaging/changes.test.ts` pins those.

## The Discord servers model

`DiscordServers.tla` copies `onEvent` of `server/discord/supervisor.ts` and the place check of a Send in `server/discord/replies.ts`. There is one server, one draft for it, and a live route: `MessagingRoutes.tla` has the route rules.

- **Discord** names the bot's servers in READY, and sends the list of each one later. In an outage of the server the list does not come. The bot joins and leaves the server at any step. A drop hides that until a resume or the next READY.
- **The office** holds one state for the server: no session, awaited (named, and no list yet), listed, or absent. A READY starts it anew, and a removal makes it absent.
- **A Send** posts to a listed server, closes the draft for an absent one, and else answers as for a bot that is not connected, so the draft stays open. A thread that the office does not know is looked up first, and the state after the lookup decides.

| Model    | Sends | Changes and sessions | Distinct states | Time |
| -------- | ----- | -------------------- | --------------- | ---- |
| `DSSend` | 3     | 5                    | 6,433           | 1 s  |

| Property            | What it says                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| `ClosedOnlyWhenOut` | A Send closes the draft for its server only when Discord's last word is that the bot is not in it. |
| `OutIsRefused`      | After that word, a Send never answers that the bot is not connected.                               |
| `PostedOnlyListed`  | A reply goes out only to a server whose list came in this session.                                 |

The mutant `emptyList` is the fault that task b917b72b fixed: no server was known at READY, so a Send before the list closed the draft and said that the channel no longer goes to the agent. The other mutants: `awaitAll` (a server that READY does not name is awaited), `goneStaysAwaited` (a removal before the list changes nothing), `keptOverReady` (the state of the last session stays) and `noSecondLook` (the state before the lookup decides).

Limits: while the connection is down, the office keeps what the session knew, so a Send for a server that the bot left or joined then is judged by Discord's last word. The model has no channels: a channel that is gone from a listed server is a refusal in `placeOf`.

## Limits

- **inFlight.** A Send that has started goes out even if the route is removed, moved or killed before it reaches the wire. The WhatsApp bridge got its new allowlist after the send command; Discord does not check again. The member pressed Send in each case. `NoWireAfterChange` shows it.
- **restart.** The WhatsApp bridge forgets its sends on a restart, and Telegram remembers none. A send cut by the restart can go out twice (`bridge.ts` says so). `SendOnceStrict` shows it, and `SendOnce` excuses only that draft. A key of the sent ring that is only in memory, because its write failed, is lost too: if the agent was not told before the restart, a second Send can post again. The draft keeps its "may have gone out" mark, which is on disk.
- **nonceWindow.** Discord forgets a nonce after a few minutes. A second Send after a send with no answer, once that window ends, can post twice.
- **noDedup.** Telegram has no nonce, and the office keeps no send map. After a Send whose outcome is not known (no answer in time, 504), a second Send can post twice. The draft keeps its "may have gone out" mark, and the 504 tells the member to check the chat first. `SendOnce` excuses only that draft, and `SendOnceStrict` shows it in `MRDraftsTg` with no limit on. A second Send is a new tap: the page's own repeat of a Send (the same `clientMessageId`) sends nothing.
- **delegate.** On Discord and Telegram the member's privileged agent, and an app it made, may change a route: its mode, its prefix, its agent. On those routes the Send step is no boundary against a privileged agent. `MRDelegateDc` and `MRDelegateTg` check every other property with this on, `OnlyMemberChanges` too: the mutant `tokenUpdates` lets the member's API token change a route, and `OnlyMemberChanges` breaks there.
- **refusedBurst.** A live burst that the agent refused (a full queue, a usage cap), or that no live route took at the flush, is dropped, and the chat's next delivery passes it with no note. While that chat has made no later delivery, the cursor does not move over it at READY or at the office stop. The model does not have this last rule (`undelivered` in `server/discord/inbound.ts`); `server/discord/catch-up.test.ts` pins it.
- **archivedThread.** Discord lists only active threads. The office reads a thread that was archived while it was down when somebody writes in it again (Discord then sends a thread update). If nobody does, the missed messages reach no agent. The model has no archive; `CATCH_UP` names the step.
- **supergroupMove.** When Telegram upgrades a group to a supergroup during the download of a message's file, the second lookup finds no route for the old chat id, and that message is dropped. It reaches no agent. The model has no chat move.

Accepted: when an office owner is removed, the routes stay live between the agent hand-over and the messaging step, because an owner's route may go to any agent. In that short window they deliver to the agent that the heir now manages (`MRMembersOwnerWa`).

## What the tests pin

`conformance.test.ts` compares the conformance blocks with the code:

- `KEY_SCOPE` with the real `updateKey`, per chat type;
- `WHO_MAY` and `REPLIERS` with `authorizeRoute` over the real route declarations, in both directions;
- `REPLY_BY_MODE`, `SEND_AFTER` and `SEND_ANSWERS` with the real `reply()` and `answer()` of each app, over real routes, a real ask store and a real sent ring (only the bridge send, the Discord post and the Telegram Bot API call are fakes);
- that the text that goes out is the prefix at Send time and the draft's text, and that a second Send after one went out sends nothing;
- that a failed write of the sent ring after the send changes nothing for the member, the agent and the ask, in each app, and that a second Send then sends nothing more;
- that another agent of the member cannot draft or send on the route;
- `CATCH_UP` with the real supervisor, routes, store and inbound path, over a fake gateway child and fake REST answers;
- `SERVER_AT_SEND` with the same office and the real `answer()`.

`server/discord/catch-up.test.ts` pins the catch-up in detail, one case with the real gateway child.

`server/discord/replies-files.test.ts`, `server/telegram/replies-files.test.ts` and `server/whatsapp/replies-files.test.ts` pin the files of a reply: the Send posts the draft's copies (not the files as they are at Send), a refused route reads no file, and a path is checked as an ask's file. `server/whatsapp/bridge-send.test.ts` pins the WhatsApp parts: a retry sends each part once.

Other tests already pin these:

- who may answer a draft: `server/routes/handlers/asks.test.ts`;
- outside text and sender names that try to break the data block: `server/whatsapp/block.test.ts`, `server/discord/block.test.ts` and `server/telegram/block.test.ts`;
- a Telegram route that changes while a file downloads, and a chat with no live route that downloads nothing: `server/telegram/supervisor.test.ts`;
- the request id of a retried send: the replies tests.

## What it leaves out

- What the agent does with the text (prompt injection).
- The pause of company sign-in (`formal/company-sign-in`), except in `TelegramPoll.tla`: it only refuses more. On WhatsApp a burst whose flush falls in the pause is dropped. On Discord the cursors stay, and the catch-up after the pause reads its messages.
- A connect of a bot, or a WhatsApp link, that waits while its member is removed: `formal/lifecycle/Removal.tla`.
- The operator's sign-out of a member (`endMember` of the WhatsApp and Discord supervisors, `disconnect` on Telegram): it takes all their routes at once, as a removal does.
- Gmail (`server/gmail/`): which agent gets an email, and its reply. The reply takes the same path as the others (one answer at a time, the early mark, the sent ring, the refusals), but it needs two presses, because Google asks a question before it sends. To the model, the first press is a Send that Google refuses: nothing goes out, and its own mark goes. The question, the try that brought it and the arguments that must not change are not in the model. A draft in Gmail takes the same path with one press. After a press with no answer, the next one first looks for the draft in Gmail and makes no second one; that look is not in the model. `server/gmail/*.test.ts` checks them.
- How the WhatsApp bridge, Discord and the Telegram Bot API work inside, and the Telegram bot's token (security audit 4.10).
- The rate limits (20 sends in 10 minutes, 5 drafts per route), beyond the slot bounds.
- The member's change of a draft's priority: it keeps the draft open, unsent, with the same text and version.
- The step asks that create a route (`whatsapp-route`, `discord-route`, `telegram-route`).
- How long the chat log keeps messages.
- The save of a WhatsApp message's file, a step before the flush: it goes to the agent of the route as it is after the download, and a delivery to another agent leaves it out. `server/whatsapp/inbound.test.ts` pins both.
- A queued message that waits in the agent's queue when its route is removed: the model ends a delivery at the enqueue, and a kill drops the queue.
- The office and privileged agents: in the model they are at Standard. `REPLIERS` says all three may reply.
- An office owner who loses the role: the office then runs `checkMember` on their routes. The model has no step for it (m's role is a constant).
- Room access (`agent_out_of_rooms`): the model has no rooms. A move of the agent to a room the member cannot access, or a member who loses access to its room, marks the route dead at once (task 00d83732 slice 17), as the other kinds do. The fit in `OnlyRoutedAgent` is the fit without the room term.
- A mark that cannot be written: before the send, the send stops. A clear that fails leaves the mark. A failed write at a 504 is a disk failure.
- A server stop between the delivery of an answer and the close: the boot settles it from the answering mark (`formal/asks` checks it).
- A failure of the policy core: no route check in the model fails. In the code a failure skips the delivery, refuses the reply or the Send, and marks nothing dead.
- The boot: at start both routes modules check every member's routes (task 00d83732 slice 17), so a route that stopped fitting while the office was down is dead from the start. Until the agents are back, a check refuses the route but marks nothing (task 7c111bba).
