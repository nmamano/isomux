# Phone apps: the plan

Status: the first app (task 1 in section 6) is in [`mobile/`](../mobile/README.md); the rest is a proposal.

People find Isomux in the App Store and on Google Play, install it, and open their office in it. The app is a small shell that we carry in the stores; the office inside it comes from the member's own server.

## 1. The app loads the office from its server

| | Pages from the office (chosen) | Pages inside the app |
| --- | --- | --- |
| Offices of many versions | Each office sends the pages that fit its server. | The app needs one build for each office version, or every office must update with the app. |
| Sign-in, sockets, agent-made apps | Work as in a browser: same address, same cookies. | Each needs a second way in: tokens, cross-origin rules, socket tickets. |
| Changes to the app | The shell changes only with an update from the store. The office is a web page and changes with its server. | New web files need a store update, or an updater of our own. |

Wall Game carries its pages because it has one server and one version. We have neither. [Home Assistant](https://github.com/home-assistant/iOS) has our shape: each person's own server, its web pages in the app, a push server of the project between them.

**The shell:** one Capacitor project in `mobile/`, for iOS 17.4 and Android 8 or newer. Its own screens are in the app: the first screen, the list of offices, the QR scanner, the demo. An office opens in a second web view, a small plugin of ours. Capacitor's own bridge does not fit there: it trusts a list of hosts fixed at build time, and gives each of them every plugin.

**The channel between page and shell** has a few messages (section 7). The shell takes them only from the main frame of the office's own origin (scheme, host and port), never from an agent-made app or file: a Tailscale office serves apps on other ports of the same host. Each side ignores a message it does not know, so an old office works as a plain page, and a new office works in an old app.

## 2. Finding the office and signing in

- **Address:** the person types it. The app reads the public office card (`/.well-known/isomux-office`), which offices already have for floors, and shows the office's name.
- **QR code:** the app scans the one in Settings > You > New device.
- **Sign-in link:** paste it, or tap "Open in the Isomux app" on the page it opens. An app can claim only addresses fixed at build time, so an office on its own domain cannot open the app itself. The button goes to `https://isomux.com/open#<link>`, which can. The part after `#` does not reach our server, and that page loads no analytics and no outside script. Without the app it shows the two store buttons; after the install, the person goes back to the message and taps the link again. Opening a link does not spend it, only Accept does.
- **An office that the app does not know:** the app shows its address and asks before it adds it. Anyone can send a link to an office of their own.
- **Email code:** works as today, typed in the app. The app has one cookie store, so the Home Screen trouble (a link signs in Safari, not the app) is gone. On an iPhone, a person who signs in and swipes the app away within seconds may have to sign in again: iOS writes the sign-in to disk a little later, and an app cannot ask for it.
- **Company sign-in:** Google refuses sign-in inside an app's web view. The app opens the system's sign-in sheet, and the office answers with a one-time code (60 s) that works only with a secret the app made for that sign-in. The code comes back to an https address of ours that only our signed app opens, after a `#`, never to a custom scheme: any app can claim one. That page, too, loads no analytics and no outside script. The answer names the office that made the code, and the app takes it only from the office where it started. Without that, a hostile office could collect a code for another one.
- **Offices behind Tailscale:** work when Tailscale is on, because its VPN covers the whole phone. When the office does not answer, the app says to check it. The address must be https; without it a page gets no microphone. Agent-made apps of such an office are on ports without https, so they open in the browser.
- **The next start** opens the last office by itself. When it does not answer, the list of offices says so at its row.
- **The list of offices** has the last opened one first, each with its whole address. Back leads to it on Android. On the iPhone a small button beside the home bar does, in every office, also in an old one or one that is not signed in: the page does not reach that space and knows nothing of it. An entry in the menu of the app's icon (long press) leads there too.
- **Consent, two times:** before the first office opens, the app says who gets what the person sends. Before an office first uses the microphone, a dialog of the phone says who gets the voice. That yes is for one office, and goes when the office goes from the list.
- **Dictation in the app** needs a voice key of the office. The browser's own recognizer is not offered: on the iPhone its sound goes to Apple, and it needs one more question of iOS.
- **Report** is on the list of offices. The person writes to us about AI content, and only that text goes out.
- **"Remove"** also signs the person out on this phone, for a phone that is given on: the app deletes the cookies of the office's host. Cookies know no port, so they stay while another office of the list has the same host. iOS writes the deletion to disk a little later, so the next opening of that host deletes them again.
- **Outside links** open in the phone's default browser. Today's Safari or Chrome question is not needed in the app.

## 3. Notifications need a small server of ours

Web push does not exist in an app's web view, on [either phone](https://github.com/mdn/browser-compat-data/blob/main/api/PushManager.json). Apple and Google take a notification only from the owner of the app's key, and we cannot give that key to every office. So there is a relay between the offices and Apple or Google.

The office already encrypts each notification for one device. The app makes that key pair, the relay passes the closed message on, and the phone opens it.

| The relay | |
| --- | --- |
| Sees | the phone's address at Apple or Google and, when it registers, its IP address; the office's push key and the IP address of its server; the time and the size; one unreadable code for each agent and each chat partner (`Topic`, section 7), so it can count them and how often each one writes. One address joins the offices of one phone. |
| Never sees | the text, the agent, the member or the room |
| Stores | nothing, access logs included: the phone's address is sealed inside the address that the office sends to |

- The sealed address holds the office's push key, and the relay checks the signature of each message against it. So a leaked address is of no use to others. Each address has a rate limit, counted in memory.
- It answers 410 only when Apple or Google says that this phone's address is dead, and 5xx for a fault of its own (section 7). An office removes a phone only on that 410, so one bad key at the relay does not remove every phone.

Apple and Google see the same closed message, and Apple also that code. In the office: allow the relay's host (today only the browsers' services are allowed), leave the office's address out of the message's signature, and shorten a message to 2,700 bytes (both services stop at 4,096 after encoding). An older office keeps web push for the Home Screen app; the phone app says that the office needs an update. Nothing goes to the relay, and on Android nothing to Google, until a member turns notifications on in the app on their phone.

## 4. A call on a locked phone

**iPhone: yes, with two settings.** The app declares background audio: without it, WebKit [mutes the microphone of a hidden page](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/mediastream/cocoa/RealtimeMediaSourceCenterCocoa.mm). The page sets its audio session to "play-and-record" for the call: without that, WebKit stops the agent's voice at the lock. The page then lets the call go on, as it does on other devices.

Measured on a real iPhone, 2026-12-29: 6 minutes 21 seconds behind the lock, to the end of the call, of which 93 seconds with the phone's own voice, the fallback for Google's. The person and the agent heard each other, the microphone was never muted, and three new voice sessions opened. Behind the lock, iOS lets the page's timers run once a second, so an answer starts up to 1 second later. A longer locked call is not measured.

**Android: yes, with a microphone service.** The app starts it with the call, while it is open, and Android shows a notification as long as it runs.

**CallKit is not needed** to keep a call going. It gives the system's call screen, and calls that an agent starts. Developers [report](https://developer.apple.com/forums/thread/685268) that it takes the microphone from the web page (unchecked), so it would come with a native call.

## 5. What the first version in the stores has

- calls, which go on with a locked phone
- notifications
- share a file, photo or link from any app to an agent; the app names the office that gets it
- several offices in one app, with the QR scanner
- a demo office inside the app, which works with no network

**The first screen without an office:** "Open your office" (address, scan, paste) and "Look around", the demo. One line says that an office runs on a server of your own or your company's, with a link to the Tailscale guide.

## 6. Tasks, in order

Each ships alone. Builds and tests run on GitHub's runners, with Wall Game's workflow as the start. We do not need its updater.

1. (Built.) The first app: starts on both phones, takes an address, opens an office, signs in by email code or pasted link. Tested against a scratch office. It needs no start picture: on a real iPhone the first screen was there 0.3 to 0.7 s after the start (four starts, 2026-12-29).
2. A call with a locked phone. (iPhone: built.) Still to do: an Android phone; a call whose connection drops while the phone is locked (Wi-Fi to mobile data) comes back only at the unlock, so let it come back by itself; behind the lock, the call does not notice a voice session that hears nothing, because the page looks for sound only once a second; a longer locked call; check that the app sleeps after a call: a day later, Settings > Battery shows its time in the background.
3. List of offices, with a way back to it on the iPhone that a person sees. (Built.) Still to do: QR scanner, demo inside, files up and down on Android.
4. The channel, in the shell and in the office. (Built: `hello`, `theme`, `call`, `call-end`.) The other messages come with tasks 5 and 7. An office without the channel has dark bars on Android. Still to do: in the first visit after a sign-in, Back (on the iPhone the swipe from the edge) loads the sign-in page again and ends a call with no question.
5. Notifications: relay, office, the page (built), Android (built, not tried with Google itself yet), iPhone.
6. "Open in the Isomux app", `isomux.com/open`, company sign-in. On Android, a first screen that is not the task's root ends itself: with a link it must pass the address on first.
7. Share to an agent ("Sharing" in section 7): the page, Android, iPhone.
8. (Built: consent, Report.) Still to do: Google Play's declaration of the microphone service, store pages, test groups, review, and the iPhone's privacy manifest, which must give a reason for UserDefaults.

## 7. The messages

The contract between the shell, the office's page, the office's server and the relay (tasks 4, 5 and 7), and the only place for it. Each side skips a message type or a field that it does not know, so the contract grows without a version number.

### Page and shell

In the app, `window.isomuxApp` exists in the office's pages, from before their first script. It has Android's shape ([addWebMessageListener](https://developer.android.com/reference/androidx/webkit/WebViewCompat)); on the iPhone the shell adds a script with the same one. Each message is one JSON text with a `type`. The page sends with `isomuxApp.postMessage(text)` and listens with `isomuxApp.onmessage` (`event.data`). An old Android web view has no `isomuxApp`: the office is then a plain page.

**Who may speak.** An agent's file has an address of the office and can fill the main frame, with an opaque origin. So the shell goes by what the phone says of the sender of each message (Android: `sourceOrigin` and `isMainFrame`; iPhone: `frameInfo`), never by the address of the web view. It takes a message only from the main frame with the office's own origin; an opaque origin is refused. It sends only to a document that has said `hello`, so after each new load it is silent until the next `hello`.

| From the page | What the shell does |
| --- | --- |
| `{type:"hello", signedIn, takes:[...]}` | Answers `hello`. The page sends it at each load, once it can take messages, also at the sign-in, again when `signedIn` changes with no load, and when Back brings the page out of the browser's memory. `takes` holds the types that the page understands. Each `hello` starts from zero, with no call. |
| `{type:"theme", color:"#rrggbb"}` | Colors the bars on Android, until the next load. The iPhone reads the page's theme color itself, and has no "theme" in its `takes`. |
| `{type:"call", on:true, text}`, `{type:"call", on:false}` | Whether the call has the microphone: "off" also when it stops and waits for Continue. Android starts and ends the microphone service; `text` stands in its notification ("Call with Ana's agent"). A new load, the end of the page's process and leaving the office end it too. Both phones ask the person before they leave an office with a call. |
| `{type:"badge", count}` | The iPhone remembers the count for this office. The icon shows the sum of all offices; the count of an office that is not open is the last one it sent. Android has no "badge" in its `takes`: its launcher puts a mark of its own on the icon while a notification stands. |
| `{type:"recording", on}` | While it is on, a notification of this office shows only "Isomux", as in the browser (`ui/sw.js`). |
| `{type:"notifications", want:"on"\|"off"\|"state"\|"saved", key}` | See "Notifications on and off". Only "off" can have an empty `key`. |
| `{type:"share-read", id, file, offset}` | Answers one `share-part`. |
| `{type:"share-end", id}` | Forgets the shared files. |

| From the shell | What it says |
| --- | --- |
| `{type:"hello", phone:"ios"\|"android", takes:[...]}` | The types that this shell understands. The page shows a control only when its type is in the list. The shell can say it again: the page then sends its color, its call, its badge and its recording mode again, asks for the state of the notifications, and sends no `hello`. Android does so at the start of each load, because it hears of the load late, when the new page can have spoken already. Both phones do so when they have a new address for notifications, because a page can stay open for days, and when the person comes back with another choice in the phone's settings for notifications. |
| `{type:"notifications", want, state:"on"\|"off"\|"denied"\|"failed", device?, save?, replaces?}` | One answer for each question, in their order, but none for "saved"; `want` is the one of the question. "denied": the person said no, and only the phone's settings change that. It is an answer to "state" too, and has the `device` when there is a registration, so that a sign-out finds it. "failed": Apple or Google, or the relay, gave no address within 20 seconds. One that comes later is kept, and the next "on" finds it. |
| `{type:"open", path}` | The person tapped a notification of this office. The page goes there with a new load, which ends a call. So with a call the shell first asks, as before it leaves the office, sends `call-end`, and sends `open` after the page's "off" or after 1 second. When the call ends by itself while the question stands, the question goes and the shell sends `open`. |
| `{type:"call-end"}` | The person ended the call in Android's notification, or by leaving the office. The page sends what still waits and then `{type:"call", on:false}`. The shell leaves then, or after 1 second. |
| `{type:"share", id, text?, files:[{name, mime, size?}]}` | The person shared something to this office. It comes after each `hello` with `signedIn:true`, and at once when the page has said it already, until `share-end`. The page skips one that it has. |
| `{type:"share-part", id, file, offset, data, last}` | At most 256 KB of the file, as base64. `{..., error:true}` for an unknown id, file or offset. |

- The page sends `badge` and `recording` after each `hello`, of either side, and `badge` also after the answer "on" to "on", because "off" has set it to 0.
- `open`: the page resolves `path` against its own origin; any other origin opens "/". The app does the same when it opens an office from a notification. For a page that does not take `open`, Android loads the path itself, always behind the office's own address, so it leads to no other place. When another office is open, the app changes to the office of the notification.
- A share belongs to one office ("Sharing", below). Its id is random, and for another office it is an unknown id.
- An office that is signed in and whose `takes` has no "share" cannot take a file: the app says that the office needs an update. The same holds for a page that has loaded and sends no `hello` for 20 seconds.
- The way back to the list of offices needs no message: the shell has its own (task 3).
- Company sign-in (task 6) adds its messages with its own review.

### Notifications on and off

`key` is the office's public push key. For each office the app keeps at most one registration: a key pair (P-256), a 16-byte secret, a random id (16 bytes, base64url), the relay's address and the `key` it is for.

- **"on":** with a registration for this `key`, the answer has its `device`. With none, the app asks the person first, in its own words and with the office's whole address, and only then comes the phone's own question. The phone asks once for the whole app, so without the app's question a second office could turn itself on. Then the app registers at the relay.
- **"state":** the same answer, but it never asks and never registers.
- **One question at a time:** the page asks "state" or "on" only when the one before has its answer. A `hello` of the page drops an open question on both sides, and the shell sends no answer to it. A second `hello` of the shell drops nothing. The page skips an answer whose `want` is not the one of its open question. "off" and "saved" never wait.
- **"off":** deletes the registration with its keys, takes the office's notifications off the screen, and sets the badge to 0. A `key` that is not the one of the registration does the same: the office has new keys. So does taking the office out of the app. At a sign-out in the app the page removes the device at the office, with `replaces` (below) also the old one, and sends "off": the first alone may not reach the office, and the second alone leaves an iPhone with "New message in Isomux".
- **`device`** is `{endpoint, keys:{p256dh, auth}, label}`, the body that the office's route for a push device takes today.
- **`save:true`** stands in each answer until the page sends "saved". When the device is in this member's list, the page sends "saved". When it is not, the page saves it by itself only for an answer with `replaces` (below). Without `replaces`, the first try did not reach the office, and another member can be signed in now: it shows as Off, and the next press saves it. Without `save`, a device that is not in this member's list also shows as Off, and the page sends nothing: it was removed there, and the office sends it no more, or another member is signed in now. A list that did not load is not an empty list.
- **A press on the button** always works. The page sends `asked:true` with the device, and the device belongs to who turned it on last, as today.

**A new address.** The app registers again when Apple or Google gives the phone a new token, and when it is opened with a registration older than 30 days. Only the address is new: the key pair, the secret and the id stay, because the office sends to the old address until the swap. The old address would still work, so the office must swap the two: the answer has `save:true` and `replaces`, the id (`pushDeviceId`) of the last device that the page confirmed with "saved". With no such device there is no `replaces`. The page sends the new device with that id, and the member does nothing. The office's route checks in this order:

1. The new device is already in this member's list: yes, and nothing changes. The answer to the first try was lost.
2. With `asked:true`: it saves the new device, and takes the old one out of this member's list, and out of another member's list when the secret (`auth`) is the same. The id alone is no secret: the server's log has it.
3. The old one is in this member's list, also as ended: it changes both in one step.
4. Else it answers 409 and changes nothing: the member removed the old one, or another member is signed in. The page shows Off and sends nothing.

Without `replaces`, the route does what it does today.

**An ended device** (below) has `ended:true` in the member's list (`PushDevice`), and counts as removed for everything else. What removes a member's devices removes the ended ones too: a sign-out in the app, the end of all their sessions, the removal of the member. Else a phone that was signed out would swap itself in again. When the answer has no `save` and its device is an ended one, the page shows Off, and a press sends "off" and then "on": "on" alone gives the same dead address.

### Sharing

The person picks Isomux in the share sheet of another app, then the office when the app has several, then in the page the agent. The page puts the text at the end of that agent's draft and attaches the files. The person presses Send.

- **iPhone:** Apple lets no share extension open its app. So the extension keeps the share in the app group's folder and says to open Isomux, which then opens that office.
- **Android:** a screen of its own takes the share, because the other app can start it inside its own task, and it stays until the files are copied: the right to read them ends with it. It takes only `content:` addresses, and none of our own app, else another app could make us attach our own files. The name, type and size that the sender gives are only hints.
- **Limits:** 20 files, each at most `MAX_UPLOAD_BYTES`. A larger one is in `files` with its `size` but is not kept: the page says so and does not ask for it. When a copy fails, the app deletes the share and says so.
- **How long:** the app keeps at most two shares. One is the share that the page reads, from its first `share-read` to its `share-end` or the next `hello` of the page. The other waits: a new share takes its place, and the app sends it when the first one ends. Both go after 24 hours, and when their office leaves the app.
- **Which office:** with no office in the app, the share waits for the first one, and the first screen says so. When the person says no to the question about a call, it waits until they open its office. When they choose no office, it goes.
- **Android's Back** does the same as without a share. The share stays and waits for its office: only Cancel in the page gives it back.
- **Reading:** one part at a time, in order. After 20 seconds with no answer the page asks for the same part once more, and then the file fails: a phone that comes back to the app fires old timers first. A part with another `offset` is skipped.

### Phone, relay and office

The relay is `https://push.isomux.com`, for good.

1. **Phone to relay:** `POST /register` with `{phone:"ios"|"android", token, key, id}`. `token` is Apple's or Google's address of the phone: Apple's device token, or a [Firebase Installation ID](https://firebase.google.com/docs/cloud-messaging/android/get-started), to which the relay sends with `message.fid`. The answer is 201 with `{endpoint}`, an https address on the relay's host, without a port, that holds these four values and the date, sealed with a new random nonce, and the id of the sealing key. For the app and the office it is an opaque text of at most 2,048 characters. No email, name or office address goes with it.
2. **Phone to office:** the page saves `device` with the route for push devices, as a browser does.
3. **Office to relay:** the same request as to a browser's service: `POST <endpoint>`, `Content-Encoding: aes128gcm` ([RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)), `TTL`, `Urgency`, and the VAPID signature. Three differences: `sub` is a fixed address of ours, never the office's; the text before encryption has at most 2,700 bytes, which gives 2,803; and a message with a `tag` has the standard header `Topic`, the first 32 characters of base64url(SHA-256(`auth` + `tag`)): `auth` is the text in the device's keys, and both are UTF-8.
4. **The relay checks:** `k` of the signature is the sealed `key`, `aud` is the relay's origin, `exp` is not past and at most 24 hours ahead. Only then it counts the message against the address's limit: a leaked address cannot use it up. That limit holds for each phone and office: 60 at once, then 20 a minute. `/register`: 100 at once for each IP address, then 60 a minute, and the app says "failed". Sends from one IP address: 600 at once, then 300 a minute, also counted after the checks, so that nobody floods Apple through our key with invented phones. All limits are in memory, and 429 has `Retry-After`. The app's native code calls `/register`, never a page.
5. **Relay to Apple or Google:** `{o: id, m: <the encrypted body, base64url>}`, always with high priority, and `TTL` as the time that they keep it. Apple's message also has `mutable-content: 1`, `Topic` as its `apns-collapse-id`, `sound: "default"`, and as its text the `loc-key` `relay.message` ("New message in Isomux", in the app's languages), which shows only when the app cannot open the message. Google's is a data message, with no collapse key: Google keeps only a few for each phone.
6. **On the phone:** the app finds the office by `o`, opens `m`, and gets what a browser gets today (`PushPayload` in `server/web-push-delivery.ts`): `{title, body, tag?, url, renotify}`. `url` is a path. It makes no sound when there is a `tag` and `renotify` is false: on the iPhone the app takes the sound off. It does the same for an `o` that it does not know, an office that the person took out of the app. A message of a known office that it cannot open keeps its sound. On Android the app replaces the old notification with the same `o` and `tag`; an office never reaches another office's. With several offices in the app, the app adds the office's name from its own list, never from the message.

| The relay answers | When |
| --- | --- |
| 201 | Apple or Google took it. |
| 400 | A bad request, an address that it cannot open, or a signature that fails a check. |
| 410, with the header `X-Isomux-Relay: token-dead` | Apple answered 410, or Google answered `UNREGISTERED`. A later relay can have more values. Nothing else counts: not Google's plain 404, and not Apple's `BadDeviceToken`, which it also gives for a token of its test service (502). |
| 413 | The body has more than 2,816 bytes. |
| 429 | Too many for this address, or from this server. |
| 502, 503 | A fault of its own, or any other answer of Apple or Google, also a refused key of ours. |

Its log never has an endpoint, a token or an IP address. It uses Apple's production service: TestFlight and the App Store work, a build straight from Xcode does not.

What the office does with an answer of the relay's host. Offices out there cannot be repaired later, so these rules hold from the first office that knows the relay:

- **410 with the header `X-Isomux-Relay`, whatever its value:** it sends nothing more to this phone, and keeps the device in the member's list, marked as ended, for 90 days, so that a new address can replace it. Then it goes.
- **400, 413:** nothing is removed, and no second try.
- **401, 403, 404, 410 without the header, 429, every 5xx, a timeout or no connection:** nothing is removed. The relay never gives the first four for a sealed address, but a proxy in front of it can, for example while the relay starts again. Browsers' services keep today's rule. The office tries again for 10 minutes, with growing pauses, and `Retry-After` counts. So a restart of the relay loses nothing. A newer message with the same `tag` ends the tries of the older one. The test notification has one try: the member waits for its answer.

**Sealing keys.** Two are valid at a time. The relay seals with the newer one, and an old one stays valid for at least 180 days after the change. A phone whose app is not opened in that time gets no more notifications until it is.

**Old addresses.** The relay stores nothing, so it cannot cancel one address: an office that the person took out of the app can still make an iPhone show "New message in Isomux", because an iPhone app must show something for each message. The sealed date keeps a way open: the relay can later refuse addresses over a certain age, with 410 and a new value of the header, and offices need no change for it. The first version does not.

**Health.** `GET /health` answers 200 when the relay's keys work at Apple and at Google, else 503, with `{apple, google}` as true or false. It needs no phone, and it keeps its result for a minute, because anyone can call it.
