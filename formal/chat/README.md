# The chat model in TLA+

`Chat.tla` is a model of the room chats and of the 1:1 chats between members. TLC checks who reads, writes, changes and gets a push of which message after room, grant, pack, role, agent and member changes.

## Run it

```
formal/chat/check.sh             # the models, witnesses, mutants, gaps, ablations and the window
formal/chat/check.sh RoomBase    # one model (a .cfg name)
bun test formal/chat/conformance.test.ts formal/chat/gaps.test.ts   # the block and the gap flags against the server
```

It needs Java 11 or newer. It fetches `tla2tools.jar` (TLA+ 1.7.4) once into `~/.cache/isomux-tla` and checks its sha256. `TLC_WORKERS` and `TLC_HEAP` set the threads and the heap; `TLC_DISK_MB` stops a run whose state files grow past it. CI does not run it.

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
| `RemoveRecord`, `RemoveEvict`                                        | users delete (office-users-routes.ts): `closeApiTokensOfUser`, the agents pass to the heir, `deleteUserById`; then, after `await secretsChanged()`, `evictSessionsForUserId`                            |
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

The flags `DELETE_REMOVES_FILE`, `DM_PUSH_NEEDS_LIVE_USER` and `DM_WEB_PUSH_PACK_CUT` say what the code does today; `gaps.test.ts` pins them, so a fix turns a test red and the spec must follow. `DM_PUSH_NEEDS_LIVE_USER` tracks the push check, not the order of the removal: a fix that closes the sockets in the same synchronous block as `deleteUserById` closes the window and leaves the flag "F". The drift check on `office-users-routes.ts` (the whole file is in `sources.json`) catches that.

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

## Findings

The doc line on what a privileged agent of an office owner may change in room chat is wrong (it edits only its manager's posts and deletes any post): task 2ae032e0.

- `deletedFileServed`: a delete adds a deleted mark only. The post's file stays in the chat's files, and `GET .../chat/files/:filename` serves it to everyone who reaches the room, also a member granted later. The name is the sanitized original name, so it is easy to guess. The same holds for a 1:1 message. Task e726508f.
- `dmRemovalWindow`: a `dm_*` push goes to `sessionsForUser`, which reads no user record, and the pack filter lets a gone record through. The removal closes the member's sockets only after `await secretsChanged()`, so a peer's edit or delete in that window reaches the removed member's socket. Room chat is safe there: `canAccess` needs a user record. Task 58a85afd.
- `dmWebPushNoPack`: the web push of a new 1:1 message (`deps.notify`, `webPushDelivery.onDirectMessage`) reads no pack, so a member whose pack has no 1:1 chats still gets each new message's sender and text on every device. Task 531bd385.

## Mutants, ablations and witnesses

Each mutant puts a defect back (`Bugs`) and must break the property it names in `check.sh`: a room-bound agent in any room (`agentAnyRoom`), no token room cut (`noTokenRooms`), no pack level at the route (`noPackGate`, room and 1:1), a closed room open to owners (`closedToOwners`), a fanout without `canAccess` (`fanoutNoAccess`) or without the pack filter (`fanoutNoPack`), an edit with owner reach (`ownerEdit`), an owner delete by a room-bound agent (`ownerDeleteRoomBound`), a mark read by a room-bound agent (`markReadRoomBound`), a gain that does not mark the chat read (`noMarkOnGain`), an author from the body (`bodyAuthor`), a token that outlives its member's removal (`removeKeepsToken`), no pair check (`dmNoPair`), a 1:1 push to every socket (`dmPushEveryone`), a 1:1 push without the pack filter (`dmFanoutNoPack`), a 1:1 change by either member (`dmChangeAnyPair`), and a 1:1 post to a removed peer (`dmPostRemoved`). Each runs as `<base cfg>-<label>` in `check.sh`.

Each gap run takes one gap out of `KnownGaps`, and the property it names must then fail, so the run turns red when a fix lands and the gap is still declared. Each ablation takes one export exemption out of a property (`exportClosed`, `exportDeleted`, `exportDm`), and the property must then fail. Each witness (`W_*`, run as `<base cfg>-<witness>`) is a state where a step happened, so that a property that holds cannot hold only because its step never runs.

## What it leaves out

- What an agent read and then shows in its own chat: a privileged agent that reads another room's chat or its manager's 1:1 chats puts that text in its room's view. That is the documented soft boundary "Agents of another member" (docs/isolation-model.md); the authority model owns an agent's reach.
- Agents below Standard (their fixed office grant is the authority model's), the receptionist and other lobby agents, and agents with no manager (their posts carry an empty user id, which no identity owns: `record.cedar`).
- An upload that no post names, the web push's content and devices, backup and restore (`backup-restore`), and a shell that reads the chat folders (security audit, section 3.2).
