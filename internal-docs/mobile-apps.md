# Phone apps: the plan

Status: the first app (task 1 in section 6) is in [`mobile/`](../mobile/README.md); the rest is a proposal.

People find Isomux in the App Store and on Google Play, install it, and open their office in it. The app is a small shell that we carry in the stores; the office inside it comes from the member's own server.

## 1. The app loads the office from its server

| | Pages from the office (chosen) | Pages inside the app |
| --- | --- | --- |
| Offices of many versions | Each office sends the pages that fit its server. | The app needs one build for each office version, or every office must update with the app. |
| Sign-in, sockets, agent-made apps | Work as in a browser: same address, same cookies. | Each needs a second way in: tokens, cross-origin rules, socket tickets. |
| Changes to the app | The shell changes only with an update from the store. The office is a web page and changes with its server. | New web files need a store update, or an updater of our own. |

Wall Game carries its pages because it has one server and one version. We have neither. [Home Assistant](https://github.com/home-assistant/iOS) has our shape: each person's own server, its web pages in the app.

**The shell:** one Capacitor project in `mobile/`, for iOS 17.4 and Android 8 or newer. On Apple's side for the iPhone only: no test ran on an iPad, and an app that is in the store for the iPad must stay there. Its own screens are in the app: the first screen, the list of offices, the QR scanner, the demo. An office opens in a second web view, a small plugin of ours. Capacitor's own bridge does not fit there: it trusts a list of hosts fixed at build time, and gives each of them every plugin.

**The channel between page and shell** has a few messages (section 7). The shell takes them only from the main frame of the office's own origin (scheme, host and port), never from an agent-made app or file: a Tailscale office serves apps on other ports of the same host. Each side ignores a message it does not know, so an old office works as a plain page, and a new office works in an old app.

## 2. Finding the office and signing in

- **Address:** the person types it. The app reads the public office card (`/.well-known/isomux-office`), which offices already have for floors, and shows the office's name.
- **QR code:** the app scans the one in Settings > You > New device.
- **Sign-in link:** paste it, or tap "Open in the Isomux app" on the page it opens. An app can claim only addresses fixed at build time, so an office on its own domain cannot open the app itself. The button goes to `https://isomux.com/open#<link>`, which can. The part after `#` does not reach our server, and that page loads no analytics and no outside script. Without the app it shows the two store buttons; after the install, the person goes back to the message and taps the link again. Opening a link does not spend it, only Accept does. The app reads the link as if the person had pasted it, also for an office of its list: anyone can send one. The shell hands the address over unread, and never to Capacitor, which would keep it. (The app's side is built. The page, the two files that let the app claim it and the button come when a store has the app.)
- **An office that the app does not know:** the app shows its address and asks before it adds it. Anyone can send a link to an office of their own.
- **Email code:** works as today, typed in the app. The app has one cookie store, so the Home Screen trouble (a link signs in Safari, not the app) is gone. On an iPhone, a person who signs in and swipes the app away within seconds may have to sign in again: iOS writes the sign-in to disk a little later, and an app cannot ask for it.
- **Company sign-in** (built, but the phone's real sheet is not tried yet): Google refuses sign-in inside an app's web view, so the person is at the provider in the phone's sign-in sheet. The web view starts the sign-in as a browser does and keeps the pending cookie; the office begins the `state` with `app.`, and the app opens such an address in the sheet. The provider brings the sheet to the office's callback. There the office asks nobody and sends the whole answer on to `https://isomux.com/app/signed-in#office=…&answer=…`, an address that only our signed app can take, never a custom scheme: any app can claim one. The app opens the callback again in the web view, where the cookie is.
  - The safety rests on one thing: nobody but the app reads the answer. An attacker who began the sign-in in their own browser lacks only the code.
  - The office names itself, by its Public URL, and the app takes the answer only for the office where the person began. Without that, a hostile office could collect a code for another one. The app also compares the `state`: a foreign answer would end the person's own sign-in.
  - That page of ours loads only without the app. It has no script but one that clears the part after the `#`, no link out and no analytics.
- **Offices behind Tailscale:** work when Tailscale is on, because its VPN covers the whole phone. When the office does not answer, the app says to check it. The address must be https; without it a page gets no microphone. Agent-made apps of such an office are on ports without https, so they open in the browser.
- **The next start** opens the last office by itself. When it does not answer, the list of offices says so at its row.
- **The list of offices** has the last opened one first, each with its whole address. Back leads to it on Android. On the iPhone a small button beside the home bar does, in every office, also in an old one or one that is not signed in: the page does not reach that space and knows nothing of it. An entry in the menu of the app's icon (long press) leads there too.
- **Consent, two times:** before the first office opens, the app says who gets what the person sends. Before an office first uses the microphone, a dialog of the phone says who gets the voice. That yes is for one office, and goes when the office goes from the list.
- **Dictation in the app** works without a key, with the phone's own speech recognition: the page uses the recognizer of the web view, as in a browser. The sound can go to Apple or Google, so the app's question before the first use names them. On the iPhone, iOS then asks for the microphone and for speech recognition. Android's web view takes only Google's recognizer. On a phone without it, the mic button opens Integrations > Voice.
- **Report** is on the list of offices. The person writes to us about AI content, and only that text goes out.
- **"Remove"** also signs the person out on this phone, for a phone that is given on: the app deletes the cookies of the office's host. Cookies know no port, so they stay while another office of the list has the same host. iOS writes the deletion to disk a little later, so the next opening of that host deletes them again.
- **A file that the person saves** goes to Downloads on Android, loaded by Android itself with the sign-in of the office. On the iPhone it goes to the share sheet, which has "Save to Files" and, for a picture, "Save Image". To attach one, the person gets the phone's own picker. On Android the app first asks "Take a photo" or "Choose a file", because Android's picker has no camera; only the photo needs the person's yes to the camera.
- **Outside links** open in the phone's default browser. Today's Safari or Chrome question is not needed in the app.

## 3. Notifications

**The rule:** no message of an office goes through a server of ours, also not an encrypted one. Web push does not exist in an app's web view, on [either phone](https://github.com/mdn/browser-compat-data/blob/main/api/PushManager.json), so the app does the phone's part itself.

**Android: straight through Google**, as in a browser. The office sends its normal web push to Google, encrypted for this one phone, and the app opens it. For the address, the app asks Google's Play services on the phone in the way that Chrome does, with the office's public push key as the sender. There is no Firebase project and no library of Google in the app. Google gets what it gets for a browser: its own address of the phone, the office's push key, the IP address of the office's server, the time and the size. Until a member turns notifications on in the app, nothing goes to Google.

- **Tried** with Google's real Play services on an emulator, 2026-12-31: notifications come with the app open, closed or swiped away, in deep sleep, and after a restart of the phone. After "Force stop" in Android's settings nothing comes until the person opens the app: Android does this to every app. When the app is removed, Google answers 410 and the office drops the phone.
- **A new address can be refused at first:** on 2026-12-31 Google answered 410 at once for 17 of 60 new ones, 20 of them Chrome's own on the same phone, and took all 60 after 15 s. So the office keeps a new device (`server/web-push-delivery.ts`).
- **The risk:** Google's pages describe this only for browsers. If Google closes it, a new registration fails and the page says so. For a phone that is registered, the office gets Google's error and drops it, or the messages just stop.
- **Later, only a wake-up:** the office can then send no text at all, and the app asks the office for it. The app handles each message in one place beside the main thread (`Push.onMessage`), and one with no title shows "New message in Isomux", so an app that does not know a wake-up still shows a line.

**iPhone: our server only wakes the phone.** Apple takes a notification for an app only from the owner of the app's key, and we cannot give that key to every office. So the office asks our server (`wake-server/`) to wake the phone, our server asks Apple, and Apple starts a small part of the app (`NewsExtension`) for about 30 seconds. That part asks the offices themselves what is new, and shows it.

- **What our server gets:** the wake address, which holds Apple's address of the phone and a last day, and the IP address of the office's server. No text, title, agent, member or number of messages. It writes nothing to disk. Apple gets the same fixed line for everyone.
- **What each office sees:** the wake-up does not say which office it was, because Apple and we would then see it too. So the phone asks every office with notifications on, also when another one had the news. Each of them learns the phone's IP address and when any of the others had something.
- **When our server is down,** the messages come later. iOS starts the app now and then, when it likes, and the app then asks the offices in the same way. That does not happen after the person swiped the app away, in Low Power Mode, or with Background App Refresh off.
- **When an office does not answer,** for example because Tailscale is off, the phone shows "New message in Isomux", and the text comes at a later wake-up.
- **Tried** with an app of its own on a real iPhone, 2026-12-31: Apple took 10 of 10 wake-ups, the app's part ran at each within about a second, locked or not, and it reached the offices through Tailscale. How often iOS starts the app by itself is not measured yet.
- **The risk:** who takes over our server can read no message and get into no office. With Apple's key they could show false notifications in the name of Isomux on the phones that are woken in that time, until we revoke the key.

## 4. A call on a locked phone

**iPhone: yes, with two settings.** The app declares background audio: without it, WebKit [mutes the microphone of a hidden page](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/mediastream/cocoa/RealtimeMediaSourceCenterCocoa.mm). The page sets its audio session to "play-and-record" for the call: without that, WebKit stops the agent's voice at the lock. The page then lets the call go on, as it does on other devices.

Measured on a real iPhone, 2026-12-29: 6 minutes 21 seconds behind the lock, to the end of the call, of which 93 seconds with the phone's own voice, the fallback for Google's. The person and the agent heard each other, the microphone was never muted, and three new voice sessions opened. Behind the lock, iOS lets the page's timers run once a second, so an answer starts up to 1 second later. A longer locked call is not measured.

**Android: yes, with a microphone service.** The app starts it with the call, while it is open, and Android shows a notification as long as it runs. Its importance is normal, with no sound: with less, a phone with Android's first settings leaves it out on the lock screen (emulator, Android 16), where the person ends the call.

**CallKit is not needed** to keep a call going. It gives the system's call screen, and calls that an agent starts. Developers [report](https://developer.apple.com/forums/thread/685268) that it takes the microphone from the web page (unchecked), so it would come with a native call.

## 5. What the first version in the stores has

- calls, which go on with a locked phone
- share a file, photo or link from any app to an agent; the app names the office that gets it
- several offices in one app, with the QR scanner
- a demo office inside the app, which works with no network

**The first screen without an office:** "Open your office" (address, scan, paste) and "Look around", the demo. One line says that an office runs on a server of your own or your company's, with a link to the Tailscale guide.

## 6. Tasks, in order

Each ships alone. Builds and tests run on GitHub's runners, with Wall Game's workflow as the start; `.github/workflows/mobile-store.yml` makes the builds for the stores, and our own computer signs them (`mobile/README.md`). We do not need its updater.

1. (Built.) The first app: starts on both phones, takes an address, opens an office, signs in by email code or pasted link. Tested against a scratch office. It needs no start picture: on a real iPhone the first screen was there 0.3 to 0.7 s after the start (four starts, 2026-12-29).
2. A call with a locked phone. (iPhone: built.) Still to do: an Android phone; on a real phone, a locked call whose connection drops (Wi-Fi to mobile data) and comes back by itself; a longer locked call; check that the app sleeps after a call: a day later, Settings > Battery shows its time in the background.
3. List of offices, with a way back to it on the iPhone that a person sees. (Built.) Files to attach and to save: built. The QR scanner: built, on the app's own page (`mobile/web/scan.ts`), one for both phones. The demo: built, the one of isomux.com as pages of the app (`mobile/build.ts`).
4. The channel, in the shell and in the office. (Built: `hello`, `theme`, `call`, `call-end`.) `share` comes with task 7. An office without the channel has dark bars on Android. After a sign-in, neither Back nor the swipe leads to the sign-in page again.
5. Notifications: Android (built), iPhone (built, section 3; it needs our server, which is not live yet).
6. "Open in the Isomux app": the app's side (built); `isomux.com/open`, its two files under `/.well-known` and the button on the invite page, when a store has the app. Company sign-in: both halves and the page `isomux.com/app/signed-in` (built); in Apple's file `webcredentials` beside `applinks`, else the iPhone's sheet closes with no word. The real sheets are to be tried on real phones.
7. Share to an agent ("Sharing" in section 7): the page, Android, iPhone.
8. (Built: consent, Report, the iPhone's privacy manifest.) Still to do: Google Play's declaration of the microphone service, store pages, test groups, review.

## 7. The messages

The contract between the shell and the office's page (tasks 4, 5 and 7), and the only place for it. Each side skips a message type or a field that it does not know, so the contract grows without a version number.

### Page and shell

In the app, `window.isomuxApp` exists in the office's pages, from before their first script. It has Android's shape ([addWebMessageListener](https://developer.android.com/reference/androidx/webkit/WebViewCompat)); on the iPhone the shell adds a script with the same one. Each message is one JSON text with a `type`. The page sends with `isomuxApp.postMessage(text)` and listens with `isomuxApp.onmessage` (`event.data`). An old Android web view has no `isomuxApp`: the office is then a plain page.

**Who may speak.** An agent's file has an address of the office and can fill the main frame, with an opaque origin. So the shell goes by what the phone says of the sender of each message (Android: `sourceOrigin` and `isMainFrame`; iPhone: `frameInfo`), never by the address of the web view. It takes a message only from the main frame with the office's own origin; an opaque origin is refused. It sends only to a document that has said `hello`, so after each new load it is silent until the next `hello`.

| From the page | What the shell does |
| --- | --- |
| `{type:"hello", signedIn, takes:[...]}` | Answers `hello`. The page sends it at each load, once it can take messages, also at the sign-in, again when `signedIn` changes with no load, and when Back brings the page out of the browser's memory. `takes` holds the types that the page understands. Each `hello` starts from zero, with no call. |
| `{type:"theme", color:"#rrggbb"}` | Colors the bars on Android, until the next load. The iPhone reads the page's theme color itself, and has no "theme" in its `takes`. |
| `{type:"call", on:true, text}`, `{type:"call", on:false}` | Whether the call has the microphone: "off" also when it stops and waits for Continue. Android starts and ends the microphone service; `text` stands in its notification ("Call with Ana's agent"). A new load, the end of the page's process and leaving the office end it too. Both phones ask the person before they leave an office with a call. |
| `{type:"recording", on}` | While it is on, a notification of this office shows only "Isomux", as in the browser (`ui/sw.js`). |
| `{type:"notifications", want:"on"\|"off"\|"state", key}` | See "Notifications on and off". Only "off" can have an empty `key`. |
| `{type:"share-read", id, file, offset}` | Answers one `share-part`. |
| `{type:"share-end", id}` | Forgets the shared files. |
| `{type:"speak", id, parts:[text...], lang, voice?}` | Android reads the text with the phone's own voice ("Read aloud on Android", below). `voice` is a name of `voices`. |
| `{type:"speak-stop"}` | Ends it. The page hears nothing more of that `id`. |
| `{type:"save", name, mime, text}` | Android puts a file that the page made into Downloads. The iPhone has no "save" in its `takes`: it loads the page's own `blob:` link, with its name. |

| From the shell | What it says |
| --- | --- |
| `{type:"hello", phone:"ios"\|"android", takes:[...]}` | The types that this shell understands. The page shows a control only when its type is in the list. "dictate" is no message: it says that the web view's recognizer works. The shell can say it again: the page then sends its color, its call and its recording mode again, asks for the state of the notifications, and sends no `hello`. Android does so at the start of each load, because it hears of the load late, when the new page can have spoken already. It also does so when the phone has a new address for notifications, because a page can stay open for days, and when the person comes back with another choice in the phone's settings for notifications. |
| `{type:"call-end"}` | The person ended the call in Android's notification, or by leaving the office. The page sends what still waits and then `{type:"call", on:false}`. The shell leaves then, or after 1 second. |
| `{type:"notifications", want, state:"on"\|"off"\|"denied"\|"failed", device?, phone?, reason?}` | One answer for each question, in their order; `want` is the one of the question. "denied": the person said no, and only the phone's settings change that. It is an answer to "state" too, and has the `device` when there is a registration, so that a sign-out finds it. "failed" has a `reason`: "no-google" (no Play services), "refused" (by Google), or "no-answer" (within 20 seconds). An address that comes later is kept, and the next "on" finds it. An iPhone has `phone` in place of `device`. |
| `{type:"open", path}` | The person tapped a notification of this office. The page goes there with a new load, which ends a call. So with a call the shell first asks, as before it leaves the office, sends `call-end`, and sends `open` after the page's "off" or after 1 second. When the call ends by itself while the question stands, the question goes and the shell sends `open`. |
| `{type:"share", id, text?, files:[{name, mime, size?}]}` | The person shared something to this office. It comes after each `hello` with `signedIn:true`, and at once when the page has said it already, until `share-end`. The page skips one that it has. |
| `{type:"voices", voices:[{name, lang, default?}]}` | The phone's voices, after each `hello` with `signedIn:true`, when the engine has started, and when the person comes back to the app. Until then the page does not know them. |
| `{type:"speak", id, state:"start"\|"end"\|"error"}` | One "start" at the first sound, then one "end" after the last word, or one "error". After an "error" the page drops all texts that wait. |
| `{type:"share-part", id, file, offset, data, last}` | At most 256 KB of the file, as base64. `{..., error:true}` for an unknown id, file or offset. |

- A share belongs to one office ("Sharing", below). Its id is random, and for another office it is an unknown id.
- An office that is signed in and whose `takes` has no "share" cannot take a file: the app says that the office needs an update. The same holds for a page that has loaded and sends no `hello` for 20 seconds.
- The way back to the list of offices needs no message: the shell has its own (task 3).
- Company sign-in needs no message: the app goes by the addresses that the web view opens.

### Read aloud on Android

Android's web view has no `speechSynthesis`. When the shell takes "speak", `ui/app-speech.ts` puts one on the page under the browser's names, so read aloud and the fallback voice of a call need nothing of their own. The iPhone's web view has its own.

- **No text leaves the phone.** The app offers and uses only voices that need no network, and the privacy page says so. An engine that only just runs can say that it has no such voice, so the app asks again for 15 seconds. With none by then, or an engine that does not start, the shell says `hello` again without "speak", and the page takes the button away.
- **It stops** at a new load, when another app takes the sound (not for the sound of a notification), and when the person leaves the app, except in a call. All but the new load are an "error" for the page. While it reads, the screen stays on.
- **In a call** it uses the sound of the call, also behind the lock.
- **Android 17** silences apps that play in the background, and here the engine plays, not our app. By Android's source, an engine that targets less than API 37 keeps its sound while our office shows or has a call; no phone has shown it yet. For one that targets 37 it is open. If Android silences it, our app can let it write the sound and play it itself.

### Notifications on and off

This is Android's side. The iPhone's differences are under "Notifications on the iPhone".

`key` is the office's public push key. For each office the app keeps at most one registration: a random id (16 bytes, base64url), the address at Google, a key pair (P-256), a 16-byte secret, and the `key` it is for. The page keeps a note in its own storage: in the list of which member this phone is, and as which device.

- **"on":** with a registration for this `key`, the answer has its `device`. With none, the app asks the person first, in its own words and with the office's whole address, and only then comes the phone's own question. The phone asks once for the whole app, so without the app's question a second office could turn itself on. Then the app asks Google for an address.
- **"state":** the same answer, but it never asks and never registers.
- **"off":** deletes the registration with its keys and takes the office's notifications off the screen. A `key` that is not the one of the registration does the same: the office has new keys. So does taking the office out of the app. The app also ends the address at Google. When Google does not answer, it tries again at the next start and at the next message for this address; until then such a message shows nothing. A sign-out names the device to the office, which removes it when it ends the session. The page sends "off" after the answer, also when none comes, but not when the office refuses the sign-out.
- **One question at a time:** the page asks "state" or "on" only when the one before has its answer. A `hello` of the page drops an open question on both sides, and the shell sends no answer to it. A second `hello` of the shell drops nothing. The page skips an answer whose `want` is not the one of its open question. "off" never waits.
- **`device`** is `{endpoint, keys:{p256dh, auth}, label}`, the body that the office's route for a push device takes.
- **The page looks** at each load and at each `hello` of the shell: it gets the member's list from the office, and the state from the app. A list that did not load changes nothing.
  - The device is in the list: On. When the note names another device that is still in the list, that one goes. Then the page writes the note.
  - It is not, and the note names this member and another device: the phone has a new address. The page saves it with no press of the member. The office can have dropped the old one already, because Google refuses it from then on.
  - Else the page sends "off": another member is signed in now, or the member removed the phone, or its address is dead. The next "on" gives a new address with new keys, so the messages of the member before never open there.
- **One case stays:** the member removes the phone in another browser, and Google gives a new address before the phone opens the office again. The phone then turns itself on again, for the same member with a live session. Only a mark in the office could stop it.

**A new address.** Google can give a phone another address and does not say so. So the app asks for each address again when an office opens, at most once a day. The id, the key pair and the secret stay. An open page hears `hello`. For an office that is not open the app shows "Open Isomux to keep getting notifications", until its page asks for the state. A person who opens no office gets no such line, and the messages stop.

**A message** goes to `PushMessages`, which only Android's Play services can call. The app finds the registration by the id (`wp:<id>`), opens the text ([RFC 8291](https://www.rfc-editor.org/rfc/rfc8291)), and gets what a browser gets (`PushPayload` in `server/web-push-delivery.ts`): `{title, body, tag?, url, renotify}`.

- For an id that it does not have, it shows nothing. A message of a known office that does not open, or has no title, shows "New message in Isomux".
- It shows as a banner over what is on the screen (importance "high"), and it vibrates. The app cannot change that on a phone that has the channel already, so a new choice needs a new channel id. Whether it shows on the lock screen, and with its text, is the phone's own setting.
- It makes no sound when there is a `tag` and `renotify` is false. A new one takes the place of the old one with the same id and `tag`; an office never reaches another office's.
- With several offices in the app, the app adds the office's name from its own list, never from the message.
- `url` is a path. The page resolves it against its own origin; any other origin opens "/". The app does the same when it opens an office from a notification. For a page that does not take `open`, the app loads the path itself, always behind the office's own address, so it leads to no other place. When another office is open, the app changes to the office of the notification.

### Notifications on the iPhone

The page asks "on", "state" and "off" as on Android, and `key` says nothing there. For each office with notifications on, the app keeps a secret of 32 random bytes, a wake address, and which items it showed. The app and its extension share them in the app group's folder: readable after the first unlock, in no backup, and gone with the app.

- **`phone`** is `{secretHash, address?, label}`, the body of `POST /api/me/push-phone`. `secretHash` is the SHA-256 of the secret, so no page sees the secret. The office binds it to the member's session, and it ends with that session.
- **The wake address** is Apple's address of the phone and a last day, 35 days ahead, sealed for our server (`mobile/ios/App/App/WakeAddress.swift`, `wake-server/address.ts`). Each office gets another one, so two offices cannot compare them. The app gives an office the same one for 7 days: an office that could collect many could wake the phone too often.
- **Without a wake address** the phone stays in the list, and asks only when iOS starts the app. "Dead" from our server takes away only the address.
- **After 28 days** in which the person did not open the app, the phone shows "Open Isomux to keep getting notifications", because the session at the office ends after 30.
- **`PhoneNews` answers iOS** when a line comes while the app is open, and when the person taps one. So `handleApplicationNotifications` is false in `mobile/capacitor.config.json`: else Capacitor takes this place, drops the line, and a tap leads nowhere.

**The question.** `POST /phone-news` at the office, with `Authorization: Bearer <secret>` and no cookie. The secret opens only this, and makes no session longer. The app follows no redirect.

- The body is `{have, last?}`: the ids of the items that the phone showed or counted, and `last` when it asks nothing more.
- The answer is `{items:[{id, tag, title, body, url, sound}], more, gone}`: what is new, the ids of items whose text is gone, and the tags of lines that go from the phone. 401 means that the session is over. During a pause the answer is empty.

**What the office keeps** (`server/phone-notifications.ts`) is in memory. A restart loses it, and the messages stay in the office.

- An item waits until the phone names its id. The phone does that after it added the lines. In the extension the newest one goes to iOS right after that, because iOS can stop the extension as soon as it has it. An item whose line iOS refuses is not named, so it comes again.
- At each question the office checks again whether the item still waits for the member, and whether they may still see it.
- At most 20 items keep their text, for 24 hours. Of the others the phone shows only the number, for up to 30 days. Pages and rings keep their text longest.
- The office wakes a phone at most once a minute. While an item waits, it wakes the phone again after 1, 10 and 60 minutes, then every 6 hours. A new item starts this from the beginning, because nothing says whether the last wake-up reached the phone.

**On the phone** (`mobile/ios/App/News/`) a wake-up, a start by iOS and the open app all do the same round.

- The round asks all offices at the same time. It ends 2 seconds after the first one with news, or after 20 seconds.
- A lock in the shared folder stands before and after the questions, never during them: an office that sleeps would hold up the message of another one. When a newer question had its answer first, the older answer is dropped.
- The newest item takes the place of the wake-up's own line. When there is nothing new, a line that stands takes that place with no sound. With no line at all, it says "Nothing new in Isomux": Apple shows something for each wake-up.
- When an office does not answer, the wake-up's own line stays. It takes the place of the one before, and makes a sound only when none stood.
- The name of the office comes from the app's own list, and a tap leads only to a path in that office. In a call the app asks first, as on Android.

### Sharing

The person picks Isomux in the share sheet of another app, then the office when the app has several, then in the page the agent. The page puts the text at the end of that agent's draft and attaches the files. The person presses Send.

- **iPhone:** Apple lets no share extension open its app. So the extension keeps the share in the app group's folder and says to open Isomux, which then opens that office. An agent does not read HEIC, Apple's format for photos: the app takes the JPEG that Photos offers, or makes one of at most 4,096 pixels.
- **Android:** a screen of its own takes the share, because the other app can start it inside its own task, and it stays until the files are copied: the right to read them ends with it. It takes only `content:` addresses, and none of our own app, else another app could make us attach our own files. The name, type and size that the sender gives are only hints.
- **Limits:** 20 files, each at most `MAX_UPLOAD_BYTES`. A larger one is in `files` with its `size` but is not kept: the page says so and does not ask for it. When a copy fails, the app deletes the share and says so.
- **More than one:** the app keeps each share. The page gets the oldest one of its office, and the next one after its `share-end`. The page reads a share from its first `share-read` to its `share-end` or the next `hello` of the page.
- **How long:** a share goes after 24 hours, unless the page reads it then, and when its office leaves the app or is too old to take it.
- **Which office:** with no office in the app, each share waits for the first one, and the first screen says so. On the iPhone the app opens the office of the newest share. An older one to another office comes when the person leaves the app and comes back, and the open office is signed in, with no call and nothing more to ask about. When they come by a link or ask for the list, each share waits for the next return. On Android each share opens its own office, and an older one waits until the person opens its office. When the person says no to the question about a call, it waits until they open its office. When they choose no office, it goes.
- **Android's Back** does the same as without a share. The share stays and waits for its office: only Cancel in the page gives it back.
- **Reading:** one part at a time, in order. After 20 seconds with no answer the page asks for the same part once more, and then the file fails: a phone that comes back to the app fires old timers first. A part with another `offset` is skipped.
