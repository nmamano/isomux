# The chat model in TLA+

`Chat.tla` is a model of the room chats and of the 1:1 chats between members. TLC checks who reads, writes, changes and gets a push of which message after room, grant, pack, role, agent and member changes.

`ChatFiles.tla` is a second, small model: the files of one chat when a read or a write fails once. TLC checks that no failure erases a member's read mark, serves a deleted post's file or hides posts ([below](#the-chat-files-model)). `Chat.tla` takes the files as readable.

## Run it

```
formal/chat/check.sh             # the models, witnesses, mutants, gaps, ablations and the window
formal/chat/check.sh RoomBase    # one model (a .cfg name)
bun test formal/chat   # the two blocks and the gap flags against the server
```

A cfg whose name starts with `Files` checks `ChatFiles.tla`, the others check `Chat.tla`. It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. CI does not run it.

## What the model holds

- **Members:** the office owner `o` (the heir), `m` (an owner at the start, so that a demotion exists) and the member `v`. Each member is live or removed, has a role, room grants, a pack that sets the level of the room chat and 1:1 chat areas (none, read, write, or no pack), one office session (live, expired or none) with its socket, and one API token. `m`'s token is limited to `r1`.
- **Rooms:** the lobby, `r1` and `r2`. A room closes only with no live agent in it and leaves every grant list. A new room id is random hex drawn until it is free of the live rooms' ids and of every chat folder under `room-chats/` (`createRoom`), so a new room never opens with a closed room's chat.
- **Agents:** `a` is `m`'s agent in `r1` at Standard, `b` is `v`'s agent in `r2` at Privileged. Each is live or killed, has a room, a manager and a stop. The agent's token carries its manager and stop, and the server mints it again at each change (`setManager`, `applyPrivileged`), so the model reads both live. An app and a schedule run pass no chat route.
- **Room chat:** posts with their member, their agent (when an agent wrote them), a deleted mark, an edit and a file; one read pointer per member and room.
- **1:1 chats:** the three pairs of members; messages with their member, a deleted mark, an edit and a file.

| Action                                                               | Copies                                                                                                                                                                                                  |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SignIn`, `Expire`, `FrameRecheck`, `RevokeToken`                    | a session and its socket; a session that passes its limit, and the per-message recheck (`revalidateByHash`) that closes its socket at the next frame; a token revoke                                    |
| `SetRooms`, `SetPack`, `SetRole`                                     | users update; `notifyAccessChange` marks each newly reached room chat read (`newlyReachedRooms`, `markRoomChatsRead`, office-session-projection.ts `openNewRoomChatsRead`)                              |
| `RemoveRecord`, `RemoveEvict`                                        | users delete (office-users-routes.ts): `revokeApiTokensOfUser`, the agents pass to the heir, `deleteUserById`; then, after `await secretsChanged()`, `evictSessionsForUserId`                           |
| `Restore`                                                            | `restoreUserRecord`: the record comes back with its id, grants and pack; no token or session                                                                                                            |
| `CloseRoom`, `MoveRoom`, `Kill`, `Revive`, `SetManager`, `SetAccess` | the room and agent routes                                                                                                                                                                               |
| `RoomRead`, `RoomFile`                                               | `roomChat.page` and `roomChat.getFile`, through the route gate (`authorizeRoute`) and `roomChatReach`                                                                                                   |
| `RoomPost`, `RoomReact`, `RoomEdit`, `RoomDelete`, `RoomMarkRead`    | `roomChat.post` (with `roomChat.upload` first, or no file), `pin` and `thumbsUp`, `edit` (`chatEditAllowed`), `delete` (`chatDeleteAllowed`, `hasOfficeOwnerReach`), `markRead` (`chatMarkReadAllowed`) |
| `DmRead`, `DmFile`, `DmPost`, `DmThumbs`, `DmEdit`, `DmDelete`       | the `memberDms.*` handlers: `pairOf`, the `peer_removed` refusals, `dmChangeAllowed`                                                                                                                    |
| (in each write)                                                      | the pushes: `room_chat_*` to the sockets of `sessionsForRoomAccess` (`canAccess` read live), `dm_*` and `room_chat_read` to `sessionsForUser`, each through the pack filter of `officeSend`             |
| `Export`                                                             | `office.startExport` (office-export.ts): an office owner's copy of every room chat, closed rooms too, every 1:1 chat and the files, whole                                                               |

The `/api/members-chat` routes are the lobby's room chat (the same handlers), and the office MCP server's `room_chat_*` tools call the same routes (`registerRoomChatTools`, through `call()`), so the route steps cover both.

### Rules that read like gaps but follow the code and the docs

- **Pin has no author rule.** Anyone who reaches a room pins or unpins any post, a room-bound agent and a room-limited token too. The docs say nothing about it; this is the code's rule.
- **An agent's own posts.** An agent that is not privileged edits and deletes its own posts by its agent id, also after a manager change, when the post still carries the old manager's user id. The old manager's session still edits those posts by user id (developer-api.md).
- **The lobby and a room-limited token.** `roomChatReach` passes the lobby before the room check, so a token limited to other rooms still reads and writes the lobby chat (room-chat.md: "the lobby always").
- **A closed room.** The routes refuse a closed room's chat to everyone, owners too (404). Only an owner's export reads it.
- **A restore** keeps the member's read pointers where they were, so the posts of the absence count as unread.

## The decision tables

The conformance block holds the server's answers: `ROUTE_GATE` (`authorizeRoute` on every chat route, for each identity kind of a member with a pack, at each level), `OP_ROUTES`, `ROOM_REACH` (`roomChatReach`), `ROOM_ACCESS_GUARD` and `ROOM_ACCESS_ROOM` (`roomAccess`, uses "guard" and "room"), `NO_USER_ROOM_ACCESS`, `OWNER_REACH` (`hasOfficeOwnerReach`), `RECORD_DECISIONS` (`chatEditAllowed`, `chatDeleteAllowed`, `dmChangeAllowed`), `MARK_READ_SCOPES`, `EVENT_AUDIENCE`, `PUSH_AREA`, `PUSH_LEVELS` and `ROOM_ID_SOURCE`. The steps read the tables; the properties read only the policy that the docs state, so TLC checks the tables against that policy in each reachable state. `ASSUME`s bound the rows the model's identities do not reach (other agent stops, apps, schedule runs, other event audiences).

The flags `DELETE_REMOVES_FILE`, `DM_PUSH_NEEDS_LIVE_USER` and `DM_WEB_PUSH_PACK_CUT` say what the code does today; `gaps.test.ts` pins them, so a fix turns a test red and the spec must follow. `DM_PUSH_NEEDS_LIVE_USER` tracks the record check in `wsPushAllowed`, for a push of any kind: closing the sockets earlier in the removal would still leave the flag "F".

## What it proves

| Property               | Claim                                                                                                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RoomReadOnlyAccess`   | A page or a file of a room's chat goes only to an identity whose member is live, reaches the room now and has room chat read: a room-limited token only in its rooms and the lobby, a room-bound agent only in its current room. |
| `RoomWriteOnlyAccess`  | A post, a pin, a thumbs-up, an edit, a delete or a mark read in a room comes only from such an identity with room chat write. A closed room takes none.                                                                          |
| `RoomPushOnlyAccess`   | A `room_chat_*` event reaches only a socket of a live member with a live session who reaches the room now and has the area (with the expiry window below).                                                                       |
| `RemovedReadsNothing`  | A removed member makes no request and gets no push or web push.                                                                                                                                                                  |
| `ChatChangeOnlyAuthor` | A room-bound agent changes only its own posts; any other identity only its member's posts, and deletes any post with office-owner reach (never a room-limited token).                                                            |
| `PointerOnlyOwn`       | A read pointer moves only by its member's own identity that is not room-bound, or to the newest post when the member newly reaches the room.                                                                                     |
| `GainOpensRead`        | A room chat that a grant, a promotion or a pack newly opens shows no old post as unread.                                                                                                                                         |
| `DmOnlyPair`           | A 1:1 chat's messages, files, pushes and web pushes reach only its two members, through their session, their token or their privileged agent (an owner's export aside).                                                          |
| `DmPushOnlyAccess`     | A `dm_*` event reaches only a socket of a live member with a live session and the 1:1 chat area (with the expiry window below), and a web push of a new message only a live member whose pack has the area.                      |
| `DmWriteOnlyPair`      | A 1:1 message, thumbs-up, edit or delete comes only from one of the pair, with 1:1 chat write, as that member.                                                                                                                   |
| `DmChangeOnlyAuthor`   | Only the member who wrote a 1:1 message changes it.                                                                                                                                                                              |
| `DmPostOnlyLive`       | A 1:1 post or thumbs-up only while both members are live.                                                                                                                                                                        |
| `ClosedOnlyOwners`     | A closed room's chat is read only through an office owner's export.                                                                                                                                                              |
| `AuthorFromToken`      | A post carries its writer's member and agent from the token, never from the body.                                                                                                                                                |
| `DeletedGone`          | After a delete, no route serves the post or the message, or its files (an owner's export aside).                                                                                                                                 |
| `ExportOnlyOwner`      | An export is a live office owner's.                                                                                                                                                                                              |

### The window

A session that passes its limit keeps its socket until the socket's next frame. Until then the socket still gets `room_chat_*` events. `RoomPushOnlyAccess` and `DmPushOnlyAccess` excuse only a push to that socket while it is open (`ExpiryExcuse`, `DmExpiryExcuse`), never one to a removed member; `RoomExpiry` and `DmExpiry` turn the excuse off, and TLC must find the push.

## Mutants, ablations and witnesses

Each mutant puts a defect back (`Bugs`) and must break the property it names in `check.sh`: a room-bound agent in any room (`agentAnyRoom`), no token room cut (`noTokenRooms`), no pack level at the route (`noPackGate`, room and 1:1), a closed room open to owners (`closedToOwners`), a fanout without `canAccess` (`fanoutNoAccess`) or without the pack filter (`fanoutNoPack`), an edit with owner reach (`ownerEdit`), an owner delete by a room-bound agent (`ownerDeleteRoomBound`), a mark read by a room-bound agent (`markReadRoomBound`), a gain that does not mark the chat read (`noMarkOnGain`), an author from the body (`bodyAuthor`), a token that outlives its member's removal (`removeKeepsToken`), no pair check (`dmNoPair`), a 1:1 push to every socket (`dmPushEveryone`), a 1:1 push without the pack filter (`dmFanoutNoPack`), a push to a member whose record is gone (`pushGoneRecord`, `dmPushGoneRecord`), a 1:1 web push without the pack cut (`dmNotifyNoPack`), a 1:1 change by either member (`dmChangeAnyPair`), a 1:1 post to a removed peer (`dmPostRemoved`), and a deleted post's or message's file still served (`deletedFileServed`, room and 1:1). Each runs as `<base cfg>-<label>` in `check.sh`.

Each gap run takes one gap out of `KnownGaps`, and the property it names must then fail, so the run turns red when a fix lands and the gap is still declared. Each ablation takes one export exemption out of a property (`exportClosed`, `exportDeleted`, `exportDm`), and the property must then fail. Each witness (`W_*`, run as `<base cfg>-<witness>`) is a state where a step happened, so that a property that holds cannot hold only because its step never runs.

The defects of `ChatFiles.tla`: a failed read of `reads.json` (`readsErrorEmpty`), of a month (`monthErrorEmpty`) or of the folder list (`folderErrorEmpty`) taken as an empty file; a second read of the month after the append (`readAfterAppend`); memory kept after a failed append (`failedAppendKeeps`); and one unreadable chat that stops the access-change hook (`hookStops`) or the connect (`snapshotStops`).

## The chat files model

One chat with two members, two months and up to three posts, each with a file. The disk holds the month files and `reads.json`; the server's memory holds the folded months and the index of the file names. Each step picks which of its reads fail. A write works, fails with its line lost, or fails with its line whole on disk.

| Action            | Copies                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `Post`, `Delete`  | `post` and `delete` through `append` (server/members-chat.ts)                                 |
| `MarkRead`        | `setReadPointer`                                                                              |
| `Page`, `GetFile` | `page` with its pins and the caller's mark; `attachmentPath` with its index of the file names |
| `Connect`         | the chat's summary in `full_state` (`sendProjectedFullState`)                                 |
| `AccessChange`    | `onUserAccessChanged`: `markRoomChatsRead`, then the member's sockets get their new rooms     |
| `Restart`         | memory goes, the disk stays                                                                   |

`READ_ANSWER` says what each read gives when its file is missing and when the read fails. No step reads its `meta` rows (a 1:1 chat's `meta.json`): the model has no pair, an `ASSUME` pins the rows, and `server/member-dms.test.ts` tests the behavior.

| Property                | Claim                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| `MarkMovesOnlyOwn`      | A step moves only its own member's read mark, by a mark read or a grant, and never back. |
| `DeletedFileGone`       | No answer serves the file of a post whose delete is on disk.                             |
| `PageWhole`             | A page that answers shows every live post, and no deleted one.                           |
| `FailedWritesNothing`   | A post, a delete or a mark read that answers an error after a failed read wrote nothing. |
| `SnapshotSent`          | A connect gives the member the office, also when this chat cannot be read.               |
| `AccessChangeCompletes` | An access change reaches the member's sockets, also when this chat cannot be read.       |
| `MemoryTrue`            | The months and the index in memory are what the disk has.                                |

What a failure costs, by design:

- **A month that can never be read** closes its chat: a page needs the pins of every month, so it answers 500, and the log names the file.
- **A grant whose chat cannot be read** goes on, and the room opens with its old posts unread. `GainOpensRead` in `Chat.tla` holds for readable files.
- **A mark read** counts the unread posts after it moved the mark. When that read fails it answers 500 with the mark moved; a second try gives the same mark.
- **`reads.json` that reads but does not parse** counts as no marks.

## Findings

Four gaps, all fixed:

- **A deleted post's file, fixed in task e726508f.** The file routes served a file that only deleted posts or messages name. The mutant `deletedFileServed` (room and 1:1) puts it back, and `DeletedGone` breaks on it.
- **A push to a removed member, fixed in task 58a85afd.** A push reached a socket whose member's user record was gone. The mutants `pushGoneRecord` and `dmPushGoneRecord` put it back, and `RemovedReadsNothing` and `DmPushOnlyAccess` break on them.
- **A failed read taken as an empty file, fixed in task df9949fa.** One failed read of `reads.json` erased every other member's read mark at the next mark read. One failed read of a month kept it empty in memory: its posts were gone from the page, and a deleted post's file was served again. One failed read of a 1:1 chat's `meta.json` let another pair whose ids give the same folder name (`a` with `b-c`, `a-b` with `c`) take the chat over and read it. The mutants `readsErrorEmpty`, `monthErrorEmpty` and `folderErrorEmpty` put the first two back, and `MarkMovesOnlyOwn`, `DeletedFileGone` and `PageWhole` break on them.
- **A 1:1 web push past the pack, fixed in task 531bd385.** The web push of a new 1:1 message did not check the recipient's pack for 1:1 chats. The mutant `dmNotifyNoPack` puts it back, and `DmPushOnlyAccess` breaks on it.

## What it leaves out

- In the files model: edits, pins and thumbs-ups (they go through the same `append`), the index of the pins (built and dropped as the index of the file names), and a failed write of `reads.json` (written whole, by a rename).
- The pause of company sign-in (`formal/company-sign-in`): a paused member gets no web push, and their open sockets close.
- What an agent read and then shows in its own chat: a privileged agent that reads another room's chat or its manager's 1:1 chats puts that text in its room's view. That is the documented soft boundary "Agents of another member" (docs/isolation-model.md); the authority model owns an agent's reach.
- Agents below Standard (their fixed office grant is the authority model's), the receptionist and other lobby agents, and agents with no manager (their posts carry an empty user id, which no identity owns: `record.cedar`).
- The step from a permitted call to the data it opens. `server/test-support/routes-request-ids*.test.ts` tests it: it sends each API route that takes an id the ids of other members' items and ids of no valid shape.
- The member's choice of what rings (`messageRings`): it only sends less.
- The items that the office keeps for an iPhone (`server/phone-notifications.ts`). At each question of the phone it asks the pack's rule again, so a member who lost the 1:1 chats meanwhile gets no text.
- An upload that no post names, the web push's content and devices, backup and restore (`backup-restore`), and a shell that reads the chat folders (security audit, section 3.2).
