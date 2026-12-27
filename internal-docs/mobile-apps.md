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

**The channel between page and shell** has a few messages: notifications on, call started, call ended, badge count, shared file. The shell takes them only from the main frame of the office's own origin (scheme, host and port), never from an agent-made app: a Tailscale office serves those on other ports of the same host. Each side ignores a message it does not know, so an old office works as a plain page, and a new office works in an old app.

## 2. Finding the office and signing in

- **Address:** the person types it. The app reads the public office card (`/.well-known/isomux-office`), which offices already have for floors, and shows the office's name.
- **QR code:** the app scans the one in Settings > You > New device.
- **Sign-in link:** paste it, or tap "Open in the Isomux app" on the page it opens. An app can claim only addresses fixed at build time, so an office on its own domain cannot open the app itself. The button goes to `https://isomux.com/open#<link>`, which can. The part after `#` does not reach our server, and that page loads no analytics and no outside script. Without the app it shows the two store buttons; after the install, the person goes back to the message and taps the link again. Opening a link does not spend it, only Accept does.
- **An office that the app does not know:** the app shows its address and asks before it adds it. Anyone can send a link to an office of their own.
- **Email code:** works as today, typed in the app. The app has one cookie store, so the Home Screen trouble (a link signs in Safari, not the app) is gone.
- **Company sign-in:** Google refuses sign-in inside an app's web view. The app opens the system's sign-in sheet, and the office answers with a one-time code (60 s) that works only with a secret the app made for that sign-in. The code comes back to an https address of ours that only our signed app opens, after a `#`, never to a custom scheme: any app can claim one. That page, too, loads no analytics and no outside script. The answer names the office that made the code, and the app takes it only from the office where it started. Without that, a hostile office could collect a code for another one.
- **Offices behind Tailscale:** work when Tailscale is on, because its VPN covers the whole phone. When the office does not answer, the app says to check it. The address must be https; without it a page gets no microphone. Agent-made apps of such an office are on ports without https, so they open in the browser.
- **Outside links** open in the phone's default browser. Today's Safari or Chrome question is not needed in the app.

## 3. Notifications need a small server of ours

Web push does not exist in an app's web view, on [either phone](https://github.com/mdn/browser-compat-data/blob/main/api/PushManager.json). Apple and Google take a notification only from the owner of the app's key, and we cannot give that key to every office. So there is a relay between the offices and Apple or Google.

The office already encrypts each notification for one device. The app makes that key pair, the relay passes the closed message on, and the phone opens it.

| The relay | |
| --- | --- |
| Sees | the phone's push token and, when it registers, its IP address; the office's push key and the IP address of its server; the time and the size. One token joins the offices of one phone. |
| Never sees | the text, the agent, the member or the room |
| Stores | nothing, access logs included: the phone's token is sealed inside the address that the office sends to |

- The sealed address holds the office's push key, and the relay checks the signature of each message against it. So a leaked address is of no use to others. Each address has a rate limit, counted in memory.
- It answers 404 or 410 only when Apple or Google says that this phone's token is dead, and 5xx for a fault of its own. An office removes a phone on 401, 403, 404 and 410, so one bad key at the relay would otherwise remove every phone.

Apple and Google see the same closed message. In the office: allow the relay's host (today only the browsers' services are allowed), leave the office's address out of the message's signature, and shorten a message to 2,700 bytes (both services stop at 4,096 after encoding). An older office keeps web push for the Home Screen app; the phone app says that the office needs an update. Nothing goes to the relay until a member turns notifications on in the app on their phone.

## 4. A call on a locked phone

**iPhone: very likely yes, with one setting.** WebKit mutes the microphone of a hidden page [unless the app declares background audio](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/mediastream/cocoa/RealtimeMediaSourceCenterCocoa.mm), and keeps a page awake while it records. In [a public test](https://github.com/emse-students/canari/pull/2164) without the setting, on iOS 27, a locked iPhone kept the app and the connection alive for over 3 minutes, and only the microphone was muted. [One article](https://sonofatech.com/wiki/webview-audio-suspends-in-background.html) says the sound stops after 27 seconds whatever you set, with no test details. So this is the first thing to try on a real iPhone; a simulator does not settle it.

**The test passes** when a call of 10 minutes with the screen locked works both ways: the agent hears the person, and the person hears the agent, with Google's voice and with the phone's own voice, which is the fallback.

**Android: yes, with a microphone service.** The app starts it with the call, while it is open, and Android shows a notification as long as it runs.

**CallKit is not needed** to keep a call going. It gives the system's call screen, and calls that an agent starts. Developers [report](https://developer.apple.com/forums/thread/685268) that it takes the microphone from the web page (unchecked), so it would come with a native call.

If the iPhone test fails, the shell itself records, plays and holds the connection, and the page keeps the logic. That is a much larger task, and it needs a new decision.

## 5. What the first version in the stores has

- calls that go on with a locked phone
- notifications
- share a file, photo or link from any app to an agent; the app names the office that gets it
- several offices in one app, with the QR scanner
- a demo office inside the app, which works with no network

**The first screen without an office:** "Open your office" (address, scan, paste) and "Look around", the demo. One line says that an office runs on a server of your own or your company's, with a link to the Tailscale guide.

## 6. Tasks, in order

Each ships alone. Builds and tests run on GitHub's runners, with Wall Game's workflow as the start. We do not need its updater.

1. (Built.) The first app: starts on both phones, takes an address, opens an office, signs in by email code or pasted link. Tested against a scratch office.
2. A call with a locked phone, on a real iPhone and an Android phone. Its result decides if the rest goes on as planned.
3. List of offices, with a way back to it on the iPhone; QR scanner, demo inside, files up and down on Android.
4. The channel, in the shell and in the office.
5. Notifications: relay, office, both phones.
6. "Open in the Isomux app", `isomux.com/open`, company sign-in. On Android, a first screen that is not the task's root ends itself: with a link it must pass the address on first.
7. Share to an agent.
8. Report, consent, privacy page, store pages, test groups, review.
