# Room list asks

Your manager has four lists of rooms: `shown` (on the tab bar), `tucked` (tucked at its end), `notif` (sound) and `push`. Only they can change them, so open an ask with a `member-view` step (page `action-asks`). It goes only to your manager.

`GET /api/me/view` reads the lists. It needs Standard access or above.

One room: `step` is `{"kind": "member-view", "list": "<list>", "roomId": "<room id>", "on": true}`. The create refuses 422 `unknown_room` for a room you or your manager cannot reach, and 409 `room_hidden` or `room_tucked` to turn on sound or push for a hidden or tucked room.

All rooms at once: send `"allRooms": true` in place of `roomId`, for example `{"kind": "member-view", "list": "push", "allRooms": true, "on": false}`. The rooms are the ones your manager has at the Apply. Sound or push on leaves out hidden and tucked rooms, with 409 `no_rooms` when no other room is left. `shown` takes only `"on": true`.

Push on turns sound on too; push off leaves sound as it is. Tucked on and shown off stop sound and push; sound off stops push too. Both forms refuse 409 `step_done` when the lists are already as asked.

The order of your manager's room tabs: `step` is `{"kind": "room-order", "rooms": ["<room id>", "<room id>"]}`. These rooms go first after the lobby, in this order; every other room keeps its order after them. It goes only to your manager. The create refuses 422 `unknown_room` as above, 422 `lobby_first` for the lobby, 409 `room_hidden` or `room_tucked` for a room that is not a tab, and 409 `step_done` when the tabs start with these rooms.

Safe example: `GET /api/me/view`.

## Route contract

`GET /api/me/view` takes no parameters and returns `{rooms:[{id,name,shown,tucked,notif,push}]}`: your manager's rooms in office order, hidden ones included, with true or false per list. Only an agent can call it; other callers and an agent below Standard get 403.
