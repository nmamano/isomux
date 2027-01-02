# Notifications

What rings a member's devices, and the page that sets it: Settings > You > Notifications (`ui/components/NotificationsPane.tsx`). Nil, 2027-01-01 (task 04db1d0c): a page is one kind of notification, so pages and Discord are on this page, not the other way around.

One choice per kind for the member, the same on each device that is on. A device is only on or off, and only the device itself can turn on.

Each member who can read `pager` chooses what rings and manages their devices, whatever their permission pack: it is their own phone. The Discord address and its test need `pager` write, because Discord gets office content (`RouteTokenArea.sessionFields`). An API token needs write for all of it.

## What rings

The values are in `pager-settings.json`, per member (`server/pager-settings.ts`). A value this release does not know reads as the default. Each row also has Off.

| Kind | Setting | Default | "once" is silent after a ring until |
| --- | --- | --- | --- |
| Pages (`server/web-push-delivery.ts`, `server/pager-delivery.ts`) | `pagesRing`, `repeatMinutes` | on, every 5 minutes | - |
| Inbox asks and permission waits (`server/ask-rings.ts`) | `askRings`: `every`, `once`, `urgent`, `off` | `once` | the member opens the Inbox |
| 1:1 messages | `messageRings`: `every`, `once`, `off` | `every` | the member uses that chat |
| An agent's answer to the member's own message, in a room at Push | `answerRings`: `every`, `once` | `every` | the member uses any page of the office |

- "once" ends after 4 hours at most (`ASK_RING_QUIET_MS`).
- `urgent`: P0 asks and permission waits ring, each of them.
- Answers have no `off`: no room at Push is Off. The menu and the room switches on the page are the room levels of Settings > Rooms, not a second setting. With no room on the tab bar the menu shows the stored value.
- `pagesRing` false stops both channels: no page, no repeat, no "Resolved". The page stays in the Inbox. Back on, an open page goes on from its last send. On Discord, one that never went out goes out then; on the devices it rings one interval later. A page resolved meanwhile is never told.
- Off also counts for what an iPhone has not fetched yet: each item asks the setting again (`PhoneItem.waits`).
- A setting that cannot be read counts as the default.

## Where the member is

In memory, in `server/presence.ts`, and never sent to other members.

- Each `presence_update` and ping of a visible page says how long ago the last input was (`inputAgoMs`, `ui/member-input.ts`). No `inputAgoMs` means hidden. The page also says at once when input starts again after 5 quiet minutes. A reload that nobody pressed is no input.
- At the office: a visible page with input in the last 5 minutes, on a connection that sent a frame in the last 60 seconds.
- In a chat: at the office with that chat in view, or in a call with that agent, also on a hidden page.
- With `every` an answer in that agent's chat is silent.
- With `once` an answer that comes while the member is at the office, also in that agent's chat, waits (`server/web-push-delivery.ts`). With no input after it, one ring goes out about 5 and a half minutes after the last input, for the newest answer that may still ring, and it is the first ring. An answer in a call with that agent never rings later.
- The wait is 5 minutes and one ping of the page longer, so that an input just before the end is known. A page that is hidden or cut in that time changes nothing. A restart loses the ring.
- A page that is hidden tells its last input once more (`hiddenInputAgoMs`). The hide itself is no input: a phone that turns its screen off looks the same as a member who does it. So an answer that the member read with no touch still rings.
- An input counts from when its frame arrives. A frame that the network holds back can make an input look newer than the answer, and that answer does not ring.
- 1:1 messages do not use the read marks: a chat left open on an empty desk marks each message read after half a second.
- The first rings of `once` are in memory, so a restart lets one more ring. One that no device took does not count.

## The first device

`UserRecord.pushStart`, written only by the server (`server/push-start.ts`).

- The first device ever of a member with no room at Push: `answerRings` becomes `once`, each room on their tab bar goes to Push, and the mark is `raised`. The settings come first: with the rooms alone, every answer would ring.
- `kept`: who had a device or a room at Push before. Nothing changes for them. At each boot, the members without a mark who have one of these get it.
- A room that a `raised` member reaches later (a grant, a promotion, a new room) starts at Push, in the same write as the access. Not when they turned every room off. Not the lobby.
- Known gap: `web-push.json` is not in backups. A member who had a device but no room at Push, restored from a backup of an older release, counts as new.

## Devices

- `kind` says what holds the registration: `app` or `browser`. An entry from before the field is a browser unless its address is Google's, which Chrome and the Android app share; then nobody knows, and the page shows no word. The app's page saves its own entry again with the kind.
- The same phone can be in the list twice, as the app and as the old home-screen app. The office cannot know that, so the app's page says it at an entry of the same name and removes nothing by itself.
