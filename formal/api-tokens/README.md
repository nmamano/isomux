# The API tokens model in TLA+

`ApiTokens.tla` is a model of personal API tokens over time: a member's browser mints a token with limits, the token expires or is revoked (by the member, an office owner, or the member's delete), the member's role, rooms and pack change, and the token sends to agents, does an owner-only write, drains its inbox and keeps a socket open while agents write to that inbox. TLC checks that an expired or revoked token makes no call and receives no new message, that a token never goes past its member's current reach or its own limits, that a replies-only token writes only replies to agents that wrote to it, marked as such, and that the inbox delivers an agent's message only to the token it addresses.

`TokenLog.tla` is a small second model: the log of one token and its record in `api-tokens.json`, while writes fail, callers try again and the office restarts. TLC checks that a message arrives once, that the right to reply follows the log, and that a client's read cursor misses no entry.

`TokenRelay.tla` is a third small model: one agent of the token's member at Chat, Office or Standard, and one token, with sends and inbox writes in the store's lock while the office changes (task 4e85b97d, the relay between two offices). TLC checks that an agent below Standard writes to the token only as a reply, or when the token is limited to rooms with the agent's room among them.

The `authority` model checks the same token limits in one step (what each preset may reach); this model checks what changes between the steps of one request and while a request waits.

The model copies `resolveBearerIdentityUncapped` (`server/auth-middleware.ts`) with `resolveApiToken` and `withMemberPack` (the identity is stamped at resolve), the body read, the second resolve after it (`authenticateAgain` through `opts.resolveAgain`) and `authorizeRoute` of `server/routes/executor.ts`, the token send of `conversationHandlers` (`server/routes/handlers/conversation.ts`: `decide` authorizes again through `ctx.authorizeAgain` and takes the mark from `textIsPlain` inside the lock) and `sendMessage` of `server/agent-manager.ts` (acceptance before its first await), `sendApiTokenMessage`, `enqueueApiTokenInboxMessage`, `drainApiTokenInbox`, `revokeApiToken`, `revokeApiTokensOfUser`, `mintApiToken` with the gate of `server/member-removal.ts`, `apiTokenInboxSenderOf` and the `mutate` lock of `server/api-tokens.ts`, the precondition `apiTokenInboxTargetAvailable`, `apiTokenInboxSender` (`server/isomux-office.ts`) and `liveTokenSocket` (`server/api-token-connections.ts`), the member delete of `server/office-users-routes.ts`, and the token rules of `server/policy/rules/route.cedar` and `fit.cedar` as the decision tables of the conformance block.

## Run it

```
formal/api-tokens/check.sh                  # every model, witness, mutant, gap and holds run
formal/api-tokens/check.sh ApiTokensLife    # one model (a .cfg name)
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. The whole run takes about 8 minutes with 3 workers. CI does not run it. `conformance.test.ts` and `conformance-log.test.ts` run in the normal test suite.

## What the model holds

- **The office:** office owner mO (the heir of a deleted member) and member mA, with grants on rooms r1 and r2 and maybe the `workWithAgents` pack. Agent a1 (mA's) at chat in r1, agent a2 (mO's) at standard in r2. Token t1 of mA and token t2 of mO or mA, each of one limits kind: `full` (no limits), `talkToAgents`, `repliesOnly`, `roomR1` (talkToAgents limited to r1) or `repliesAll` (`{repliesOnly: true}` with no areas axis).
- **A token request:** Resolve (the token is live, its member is there; the identity stamps the limits after the replies-only cut and the member's pack), the body read (an await the sender controls: Bun's idle timeout is 120 s per byte), Authorize (the token resolved again: a dead token is refused, and the limits and the pack are stamped again; then the stamped limits, the live room access, agent fit and reply right), then the step of its route: a send to an agent, `office.setInstructions`, or a drain.
- **The token store's lock:** one FIFO of jobs (mint, revoke, the delete's revoke, inbox writes, sends and drains); the head holds it. A send checks `isLive`, authorizes again on the token resolved again (the live pack; room access, fit and the reply right, live), takes the mark, and delivers in one step, because `sendMessage` reaches its acceptance before its first await; the log entry and its socket push come after the await.
- **The inbox:** an agent's post passes the precondition (`apiTokenInboxSenderOf`: live, owned by the agent's manager, the agent in the token's rooms and in a room the manager can access) and waits for the lock; the write checks the record and `isLive`, reads the same decision again, adds the entry and, for a token with limits, the agent's reply right. Each entry goes to the token's open socket through `liveTokenSocket`.
- **Office changes**, in families a model turns on: grants and agent moves (`rooms`), the pack (`pack`), mO made a member (`roles`), agent levels (`level`), agent managers (`manager`), kills (`kill`), expiry and revoke (`tokens`), a mint (`mint`), mA's delete and restore (`delete`).

| Model                | Families                   | Kinds (t1, t2)                              | Requests | Inbox | Distinct states | Time |
| -------------------- | -------------------------- | ------------------------------------------- | -------- | ----- | --------------- | ---- |
| `ApiTokensReach`     | rooms, level, manager      | roomR1, full (mO)                           | 1        | 1     | 45,902          | 2 s  |
| `ApiTokensPack`      | pack, level                | full, talkToAgents (mO)                     | 1        | 0     | 1,460           | 0 s  |
| `ApiTokensLife`      | tokens, roles              | talkToAgents, full (mO)                     | 2        | 1     | 2,491,121       | 33 s |
| `ApiTokensReplies`   | level, kill, tokens        | repliesOnly, repliesAll (mO)                | 1        | 1     | 57,581          | 3 s  |
| `ApiTokensInbox`     | tokens                     | talkToAgents, full (mO)                     | 1        | 2     | 304,080         | 5 s  |
| `ApiTokensDelete`    | delete, mint               | talkToAgents, talkToAgents (mA, not minted) | 1        | 0     | 1,714           | 0 s  |
| `ApiTokensWriteFail` | none; an inbox write fails | repliesOnly, full (mO)                      | 1        | 1     | 1,158           | 0 s  |

Times: 3 TLC workers on a desktop box, 2026-12-06. `MaxSteps` bounds the office changes of a behaviour (3 in Delete, 0 in WriteFail, 2 in the others); each request and inbox message runs once.

**The relay** (`TokenRelay`: 2 sends, 2 inbox writes, 2 office changes). The agent starts at Office. A write asks the precondition, which waits for the store's queued work, and then waits for the lock and reads the rule again. `TokenRelayFull` has a full token, `TokenRelayRoom` a token limited to r1. `WRITE_DECISION` holds the rule for every stop. In `ApiTokens` an inbox write is one of an agent at Standard (`INBOX_DECISION`): there the agent's level decides only the sends. TLC finds 67,821 and 37,468 distinct states.

**The log and the record** (`TokenLog`: 2 agents, one token with limits). Two inbox messages and one send, each called at most twice, the second time only after an error. In a call the save of `api-tokens.json`, the append to the log, both, or the read of the log can fail (at most 3 faults, and a failed save at the start counts as one); the owner can prune the log once a save followed its last line; the office restarts at most twice. It copies `commitEntry`, `appendLog`, `refreshLog`, and the scan of `ensureLoaded` (`scanLogSync`). The steps read `Answer` and `Arrivals`, which `TOKEN_LOG_OUTCOMES` writes out for the test. TLC finds 13,141 distinct states in 1 s.

## What it proves

| Property             | Claim                                                                                                                                                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NoDeadCall`         | A send's delivery, an owner op and a drain answer happen only while the token is live.                                                                                                         |
| `NoDeadInbox`        | No inbox entry, socket push or drain answer reaches a token that is not live.                                                                                                                  |
| `WithinReach`        | At a send's delivery or an owner op, the member's live role, rooms and pack and the token's own limits allow it.                                                                               |
| `MarkedText`         | Text reaches an agent with no data mark only when the agent fits the token's live pack and the token is not replies-only.                                                                      |
| `RepliesOnlyReplies` | A replies-only token never does an owner op, and writes to an agent only after that agent wrote to it, always marked.                                                                          |
| `HeardHonest`        | An agent gets a reply right on a token only from an entry it wrote (a failed write grants none).                                                                                               |
| `InboxToAddressee`   | An agent's message lands only in the log of the token it addressed, while that token is live, belongs to the agent's manager and has the agent's room; a socket gets only its token's entries. |
| `InboxWithinReach`   | At the write, the token's member can access the agent's room.                                                                                                                                  |
| `NoRemovedToken`     | No token minted before its member's removal acts after the removal or after a restore.                                                                                                         |
| `NoTokenOfRemoved`   | While a member is removed, the store keeps no token of that member.                                                                                                                            |

In `TokenLog`:

| Property             | Claim                                                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `ArrivesOnce`        | A caller that tries again after an error never delivers its message twice.                                                            |
| `HeardFollowsEntry`  | The token may answer each agent whose message arrived, also after a failed save, a restart and a prune.                               |
| `HeardOnlyFromEntry` | A message that did not arrive gives no right to reply.                                                                                |
| `WroteFollowsSend`   | The office knows that the token wrote to the agent once the agent has the message, also after a restart when the entry is in the log. |
| `WroteOnlyFromSend`  | A send that did not reach the agent gives it no right to write to the token.                                                          |
| `SequencesRise`      | No sequence is given twice, and the log's sequences rise.                                                                             |
| `CursorSafe`         | A client that reads after the sequence its send answered gets every later entry, also when the send's own entry is not in the log.    |

A send that the agent took while the append failed has no entry: a restart then loses the agent's right to answer (witness `W_WroteLost`), unless another save kept it. The token writes again.

In `TokenRelay`:

| Property      | Claim                                                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RelayRule`   | An agent below Standard writes to the token only after a message of the token reached it, or when the token is limited to rooms and the agent is in one. Chat never does. |
| `ToOwnToken`  | Each entry goes to a token of the agent's manager, from a room of the token that the manager can access.                                                                  |
| `MarkHonest`  | The entry of an agent below Standard carries the limited mark, by its stop at the write, and no other entry does.                                                         |
| `EndsBoth`    | An expired or revoked token delivers nothing to the agent, and takes nothing from it.                                                                                     |
| `NoLostReply` | An agent that has the token's message is not refused because the office did not record that message yet.                                                                  |

**Gaps.** No gap is open. A new one is declared in `KnownGaps` and excuses only an effect whose own facts show its window; its run in `check.sh` takes the flag out and must go red on its property.

**Snapshot and live.** `FACT_SOURCES` lists what `authorizeRoute` reads from the identity's stamp and what it reads live. The stamped role decides nothing on the modeled routes: the owner route reads `ownerUser` (live), so a token whose member stops being an owner during the body read is refused the owner op, and room reach reads the live record. The stamped limits and pack decide. The pack's rooms are stamped too, but they decide only for agents at office, folder or web, and the model's agents sit at chat or standard.

Witnesses (each must be reachable): a plain send and a marked send, an owner op, a drain, an inbox entry and its push, an expiry and a revoke, a revoke that waits behind a send, a send and a drain refused as dead, a request refused because its token ended during the body read, a send refused by its checks in the lock (Reach and Pack), a socket closed by its check, an inbox write refused as dead and one refused by its sender check in the lock, a reply by a replies-only token, mA removed and restored, a mint job that runs while the delete has closed the member, one that runs after the record went, a refused mint, a mint refused because its session ended during the body read, a failed write of the log. In `TokenLog`: a failed save after an entry, a send that is answered ok with no entry, a send refused for an unreadable log, a second try that succeeds, an entry after a send and a restart, a prune, and a repair of the reply right and of the counter at the start.

Mutants (each must break its property):

| Mutant                 | Defect put back                                                                                 | Breaks                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `noResolveExpiry`      | resolve takes an expired token                                                                  | `NoDeadCall`                                                |
| `noSendLiveCheck`      | the send does not check `isLive` in the lock                                                    | `NoDeadCall`                                                |
| `noEnqueueLiveCheck`   | the inbox write does not check `isLive`                                                         | `NoDeadInbox`                                               |
| `noSocketLiveCheck`    | a push skips `liveTokenSocket`                                                                  | `NoDeadInbox`                                               |
| `noDrainLiveCheck`     | the drain does not check `isLive`                                                               | `NoDeadInbox`                                               |
| `drainTimeAtCall`      | the drain checks the expiry against the time of the call, not of the lock                       | `NoDeadCall`, `NoDeadInbox`                                 |
| `pushAll`              | an entry goes to every open token socket                                                        | `InboxToAddressee`                                          |
| `noRepliesOnlyCut`     | a `repliesAll` token keeps its full-access writes (no `repliesOnlyLimits`, no Cedar forbid)     | `RepliesOnlyReplies`                                        |
| `noHeardCheck`         | the reply right is not checked                                                                  | `RepliesOnlyReplies`                                        |
| `heardOnFailedWrite`   | an inbox entry whose write to the log fails keeps the reply right                               | `HeardHonest`                                               |
| `noInboxRoomCheck`     | neither the precondition nor the write checks the token's rooms                                 | `InboxToAddressee`                                          |
| `noInboxOwnerCheck`    | neither the precondition nor the write checks the token's owner                                 | `InboxToAddressee`                                          |
| `tokenRoomsNotCut`     | a room-limited token's rooms are not cut by the member's live rooms                             | `WithinReach`                                               |
| `packAtMint`           | the pack is stamped at mint, not read at each resolve                                           | `WithinReach`, `MarkedText`                                 |
| `noResolveAfterBody`   | authorize, and the send's checks in the lock, run on the identity resolved before the body read | `NoDeadCall`, `WithinReach`, `MarkedText`, `NoRemovedToken` |
| `keepTokensOnDelete`   | the delete does not revoke the member's tokens                                                  | `NoRemovedToken`                                            |
| `mintIgnoresClose`     | `mintApiToken` mints for a member whose delete has closed them                                  | `NoRemovedToken`                                            |
| `mintIgnoresMember`    | `mintApiToken` mints for a member with no record                                                | `NoTokenOfRemoved`                                          |
| `noRevokeAtRestore`    | the restore brings the record back with no revoke in the lock first                             | `NoRemovedToken`                                            |
| `sendCheckBeforeLock`  | the send keeps the answer and the mark of authorize (gap `sendQueueStale` before task 61c3af30) | `WithinReach`, `MarkedText`                                 |
| `inboxCheckBeforeLock` | the write checks only the manager read before the wait (gap `inboxQueueStale`)                  | `InboxToAddressee`                                          |
| `noInboxMemberReach`   | nothing checks that the manager can access the agent's room (gap `inboxOutsideReach`)           | `InboxWithinReach`                                          |

In `TokenLog`:

| Mutant                      | Defect put back                                                       | Breaks               |
| --------------------------- | --------------------------------------------------------------------- | -------------------- |
| `saveFailThrows`            | a failed save after the entry fails the call                          | `ArrivesOnce`        |
| `appendFailThrowsAfterSend` | a failed append after the agent accepted fails the send               | `ArrivesOnce`        |
| `noLogCheckBeforeSend`      | the log is read only after the agent accepted                         | `ArrivesOnce`        |
| `heardUndoneOnSaveFail`     | a failed save takes the reply right back                              | `HeardFollowsEntry`  |
| `noHeardRepair`             | the start does not repair the reply right from the log                | `HeardFollowsEntry`  |
| `heardFromLogOnly`          | the start takes the reply right from the log alone                    | `HeardFollowsEntry`  |
| `heardOnFailedAppend`       | a failed append keeps the reply right                                 | `HeardOnlyFromEntry` |
| `noTailRepair`              | the counter does not follow the log's last entry                      | `SequencesRise`      |
| `counterFromLogOnly`        | the start takes the counter from the log alone                        | `SequencesRise`      |
| `reserveOnAppendFail`       | a send with no entry answers a number of its own, kept only in memory | `CursorSafe`         |
| `noWroteRecord`             | a send records nothing about the agent                                | `WroteFollowsSend`   |
| `wroteUndoneOnFail`         | a failed save or append takes the agent's right back                  | `WroteFollowsSend`   |
| `noWroteRepair`             | the start does not repair the right from the log                      | `WroteFollowsSend`   |
| `wroteFromLogOnly`          | the start takes the right from the log alone                          | `WroteFollowsSend`   |
| `wroteBeforeSend`           | the right is recorded before the log is read                          | `WroteOnlyFromSend`  |

In `TokenRelay`:

| Mutant                 | Defect put back                                      | Breaks                    |
| ---------------------- | ---------------------------------------------------- | ------------------------- |
| `noStopRule`           | an agent at Office writes as one at Standard         | `RelayRule`               |
| `wroteAtAsk`           | the send is recorded before the agent has it         | `RelayRule`               |
| `stopBeforeLock`       | the write uses the stop that the precondition read   | `RelayRule`, `MarkHonest` |
| `noMark`               | the entry of an agent below Standard has no mark     | `MarkHonest`              |
| `preNoWait`            | the precondition does not wait for the store's queue | `NoLostReply`             |
| `noLiveInLock`         | the write does not check that the token is live      | `EndsBoth`                |
| `noSendLiveCheckRelay` | the send does not check that the token is live       | `EndsBoth`                |

## Findings

- **A failed save after the entry** (task 7a7558ed, fixed; now the mutants `saveFailThrows`, `appendFailThrowsAfterSend`, `noLogCheckBeforeSend`, `heardUndoneOnSaveFail` and `noHeardRepair`). The office wrote a message to the token's log, or handed it to the agent, and then failed the call when a later write failed, so the caller's second try delivered it twice. The reply right was taken back too, and the start repaired only the counter. Now a message that arrived is answered ok, a send reads the log before the agent gets the message, and the start repairs the reply right from the log.
- **An expiry in the wait of a drain** (task 7a7558ed, fixed; now the mutant `drainTimeAtCall`). The drain compared the expiry with the time of its call, so a token that expired while another call held the lock read its inbox once more. Now the drain reads the time inside the lock.
- **The body read** (task 6998dc65, fixed; now the mutant `noResolveAfterBody`). The identity was resolved before the body read and not again after it, and the sender sets how long the body takes. A token revoked or expired during a slow upload still acted, with its stamped limits; a pack added in that window did not cut it. Every identity had this shape, not only tokens. Now the executor resolves the credential again after the body read and authorizes on that identity. A mint whose session was resolved before a member's delete, with a body read that lasts past the restore, is refused too: the delete ended that session.
- **The lock waits and the inbox reach** (task 61c3af30, fixed; now the mutants `sendCheckBeforeLock`, `inboxCheckBeforeLock` and `noInboxMemberReach`). A send's room access, fit and mark were decided before the token store's lock, and only `isLive` was checked in it; an inbox write checked the token's rooms and the agent's manager before the lock, not at the write; and nothing checked that the member can access the writing agent's room. Now the send authorizes again and takes the mark inside the lock, and the inbox reads its sender decision, with the member's room access, in the precondition and again inside the lock.
- **A mint during a member delete** (task 1c27b906, fixed; it was gap `mintDuringDelete`). A mint asked by the member's session before the record went, and run after the delete's token revoke (in the gap, or after the record went), left a token that worked again after a restore. A second revoke after the record would not do: a request of the gap token, queued in the lock before that revoke, still ran after the removal. Now the member is closed from the start of the delete (`server/member-removal.ts`), and `mintApiToken` refuses, in the lock, a closed member or one with no record. The restore revokes the member's tokens in the lock before the record returns, so a mint job still waiting runs first and finds no record. The mutants `mintIgnoresClose`, `mintIgnoresMember` and `noRevokeAtRestore` put each step back.

## Runs that must hold

With no gap declared, on properties no gap reaches in that model:

- **The lock is not needed for these properties** (`noTokenLock`, in Life and Replies): a send's check and delivery are one step, and the inbox write checks `isLive` in the same step as its write, so the lock orders the jobs but no property depends on it.
- **The precondition's owner check** (`noPreOwnerCheck`, in Inbox): the write compares the record's owner with the agent's manager read again in the lock, so the precondition's check only saves the wait.

## What the tests pin

`conformance.test.ts` checks the conformance block against the code, each table as a set in both directions: `SEND_DECISION` and `OWNER_DECISION` against `authorizeRoute` over the real routes and the production guard deps (the send's outcome as `textIsPlain` gives it), `INBOX_DECISION` against the `agentTokenSender` guard and `apiTokenInboxSenderOf` over real tokens in the store, `EFFECTIVE` and `PRESET_AREAS` against `withMemberPack`, `repliesOnlyLimits` and `API_TOKEN_PRESETS`, `TOKEN_REFUSED` against `apiCapabilities()`, and each row of `FACT_SOURCES` by moving the stamp alone or the office alone (a row marked `unread` must decide nothing). `conformance-log.test.ts` checks `TOKEN_LOG_OUTCOMES` of `TokenLog.tla` against the real store, with each write made to fail. `conformance-relay.test.ts` checks `WRITE_DECISION` of `TokenRelay.tla` against `apiTokenInboxSenderOf`, for every stop.

## What it leaves out

The pause of company sign-in (`formal/company-sign-in`): it only refuses more, at the resolve, in the mint and at a socket. The log's recovery of a torn or corrupt file and the legacy inbox migration (`TokenLog` starts from a log that the start can read; from one that it quarantines, the start repairs no reply right), a restart between a delivery and its answer (the client gets no answer and may send again), last-used times, the idempotency cache (it runs after auth), chat-command areas, attachments, the MCP endpoint (the same executor path), an expiry during the drain's file read (the answer is recorded at its `isLive` check), an agent's own body read before an inbox post, the refused member delete (mA is no owner, so the delete never strands the office; the route reopens mints in every outcome), a token that a version before task 1c27b906 stored for a removed member (the model starts with none; the restore's revoke removes it, and a route test pins it), and the static capability table (`authority`). The member delete has no manifest symbol: its steps sit in a route handler inside `createUsersRoutes`.
