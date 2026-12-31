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

**The shell:** one Capacitor project in `mobile/`, for iOS 17.4 and Android 8 or newer. Its own screens are in the app: the first screen, the list of offices, the QR scanner, the demo. An office opens in a second web view, a small plugin of ours. Capacitor's own bridge does not fit there: it trusts a list of hosts fixed at build time, and gives each of them every plugin.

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
- **Dictation in the app** needs a voice key of the office. The browser's own recognizer is not offered: on the iPhone its sound goes to Apple, and it needs one more question of iOS. Until the member picks Google or OpenAI, the mic button opens Integrations > Voice.
- **Report** is on the list of offices. The person writes to us about AI content, and only that text goes out.
- **"Remove"** also signs the person out on this phone, for a phone that is given on: the app deletes the cookies of the office's host. Cookies know no port, so they stay while another office of the list has the same host. iOS writes the deletion to disk a little later, so the next opening of that host deletes them again.
- **A file that the person saves** goes to Downloads on Android, loaded by Android itself with the sign-in of the office. On the iPhone it goes to the share sheet, which has "Save to Files" and, for a picture, "Save Image". To attach one, the person gets the phone's own picker. On Android the app first asks "Take a photo" or "Choose a file", because Android's picker has no camera; only the photo needs the person's yes to the camera.
- **Outside links** open in the phone's default browser. Today's Safari or Chrome question is not needed in the app.

## 3. Notifications

Open. The app shows none yet, and an office offers none in the app.

- Web push does not exist in an app's web view, on [either phone](https://github.com/mdn/browser-compat-data/blob/main/api/PushManager.json).
- Apple takes a notification for an app only from the owner of the app's key, and we cannot give that key to every office.
- **The rule:** no message of an office goes through a server of ours, also not an encrypted one.
- `mobile/android` still has a part that registers at a server of ours. No page of an office turns it on, and it goes with the next change to Android's notifications.

## 4. A call on a locked phone

**iPhone: yes, with two settings.** The app declares background audio: without it, WebKit [mutes the microphone of a hidden page](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/mediastream/cocoa/RealtimeMediaSourceCenterCocoa.mm). The page sets its audio session to "play-and-record" for the call: without that, WebKit stops the agent's voice at the lock. The page then lets the call go on, as it does on other devices.

Measured on a real iPhone, 2026-12-29: 6 minutes 21 seconds behind the lock, to the end of the call, of which 93 seconds with the phone's own voice, the fallback for Google's. The person and the agent heard each other, the microphone was never muted, and three new voice sessions opened. Behind the lock, iOS lets the page's timers run once a second, so an answer starts up to 1 second later. A longer locked call is not measured.

**Android: yes, with a microphone service.** The app starts it with the call, while it is open, and Android shows a notification as long as it runs.

**CallKit is not needed** to keep a call going. It gives the system's call screen, and calls that an agent starts. Developers [report](https://developer.apple.com/forums/thread/685268) that it takes the microphone from the web page (unchecked), so it would come with a native call.

## 5. What the first version in the stores has

- calls, which go on with a locked phone
- share a file, photo or link from any app to an agent; the app names the office that gets it
- several offices in one app, with the QR scanner
- a demo office inside the app, which works with no network

**The first screen without an office:** "Open your office" (address, scan, paste) and "Look around", the demo. One line says that an office runs on a server of your own or your company's, with a link to the Tailscale guide.

## 6. Tasks, in order

Each ships alone. Builds and tests run on GitHub's runners, with Wall Game's workflow as the start. We do not need its updater.

1. (Built.) The first app: starts on both phones, takes an address, opens an office, signs in by email code or pasted link. Tested against a scratch office. It needs no start picture: on a real iPhone the first screen was there 0.3 to 0.7 s after the start (four starts, 2026-12-29).
2. A call with a locked phone. (iPhone: built.) Still to do: an Android phone; on a real phone, a locked call whose connection drops (Wi-Fi to mobile data) and comes back by itself; a longer locked call; check that the app sleeps after a call: a day later, Settings > Battery shows its time in the background.
3. List of offices, with a way back to it on the iPhone that a person sees. (Built.) Files to attach and to save: built. The QR scanner: built, on the app's own page (`mobile/web/scan.ts`), one for both phones. The demo: built, the one of isomux.com as pages of the app (`mobile/build.ts`).
4. The channel, in the shell and in the office. (Built: `hello`, `theme`, `call`, `call-end`.) `share` comes with task 7. An office without the channel has dark bars on Android. After a sign-in, neither Back nor the swipe leads to the sign-in page again.
5. Notifications: open (section 3).
6. "Open in the Isomux app": the app's side (built); `isomux.com/open`, its two files under `/.well-known` and the button on the invite page, when a store has the app. Company sign-in: both halves and the page `isomux.com/app/signed-in` (built); in Apple's file `webcredentials` beside `applinks`, else the iPhone's sheet closes with no word. The real sheets are to be tried on real phones.
7. Share to an agent ("Sharing" in section 7): the page, Android, iPhone.
8. (Built: consent, Report, the iPhone's privacy manifest.) Still to do: Google Play's declaration of the microphone service, store pages, test groups, review.

## 7. The messages

The contract between the shell and the office's page (tasks 4 and 7), and the only place for it. Each side skips a message type or a field that it does not know, so the contract grows without a version number.

### Page and shell

In the app, `window.isomuxApp` exists in the office's pages, from before their first script. It has Android's shape ([addWebMessageListener](https://developer.android.com/reference/androidx/webkit/WebViewCompat)); on the iPhone the shell adds a script with the same one. Each message is one JSON text with a `type`. The page sends with `isomuxApp.postMessage(text)` and listens with `isomuxApp.onmessage` (`event.data`). An old Android web view has no `isomuxApp`: the office is then a plain page.

**Who may speak.** An agent's file has an address of the office and can fill the main frame, with an opaque origin. So the shell goes by what the phone says of the sender of each message (Android: `sourceOrigin` and `isMainFrame`; iPhone: `frameInfo`), never by the address of the web view. It takes a message only from the main frame with the office's own origin; an opaque origin is refused. It sends only to a document that has said `hello`, so after each new load it is silent until the next `hello`.

| From the page | What the shell does |
| --- | --- |
| `{type:"hello", signedIn, takes:[...]}` | Answers `hello`. The page sends it at each load, once it can take messages, also at the sign-in, again when `signedIn` changes with no load, and when Back brings the page out of the browser's memory. `takes` holds the types that the page understands. Each `hello` starts from zero, with no call. |
| `{type:"theme", color:"#rrggbb"}` | Colors the bars on Android, until the next load. The iPhone reads the page's theme color itself, and has no "theme" in its `takes`. |
| `{type:"call", on:true, text}`, `{type:"call", on:false}` | Whether the call has the microphone: "off" also when it stops and waits for Continue. Android starts and ends the microphone service; `text` stands in its notification ("Call with Ana's agent"). A new load, the end of the page's process and leaving the office end it too. Both phones ask the person before they leave an office with a call. |
| `{type:"share-read", id, file, offset}` | Answers one `share-part`. |
| `{type:"share-end", id}` | Forgets the shared files. |
| `{type:"save", name, mime, text}` | Android puts a file that the page made into Downloads. The iPhone has no "save" in its `takes`: it loads the page's own `blob:` link, with its name. |

| From the shell | What it says |
| --- | --- |
| `{type:"hello", phone:"ios"\|"android", takes:[...]}` | The types that this shell understands. The page shows a control only when its type is in the list. The shell can say it again: the page then sends its color and its call again, and sends no `hello`. Android does so at the start of each load, because it hears of the load late, when the new page can have spoken already. |
| `{type:"call-end"}` | The person ended the call in Android's notification, or by leaving the office. The page sends what still waits and then `{type:"call", on:false}`. The shell leaves then, or after 1 second. |
| `{type:"share", id, text?, files:[{name, mime, size?}]}` | The person shared something to this office. It comes after each `hello` with `signedIn:true`, and at once when the page has said it already, until `share-end`. The page skips one that it has. |
| `{type:"share-part", id, file, offset, data, last}` | At most 256 KB of the file, as base64. `{..., error:true}` for an unknown id, file or offset. |

- A share belongs to one office ("Sharing", below). Its id is random, and for another office it is an unknown id.
- An office that is signed in and whose `takes` has no "share" cannot take a file: the app says that the office needs an update. The same holds for a page that has loaded and sends no `hello` for 20 seconds.
- The way back to the list of offices needs no message: the shell has its own (task 3).
- Company sign-in needs no message: the app goes by the addresses that the web view opens.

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
